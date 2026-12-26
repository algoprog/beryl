# SPDX-License-Identifier: AGPL-3.0
"""PyTorch re-statement of the BasicVSR++ generator Lada uses (same weights, no mmengine).
It is the numerical reference for the converted models and the source of their weights."""
import torch, torch.nn as nn, torch.nn.functional as F, torchvision

def warp(x, flow, border=False):
    n, c, h, w = x.shape
    gy, gx = torch.meshgrid(torch.arange(h, device=x.device, dtype=x.dtype), torch.arange(w, device=x.device, dtype=x.dtype), indexing="ij")
    fx = 2.0 * (gx + flow[:, 0]) / (w - 1) - 1.0
    fy = 2.0 * (gy + flow[:, 1]) / (h - 1) - 1.0
    g = torch.stack((fx, fy), -1)
    if border:
        g = g.clamp(-1, 1)
    return F.grid_sample(x, g, mode="bilinear", padding_mode="zeros", align_corners=True)

class RB(nn.Module):
    def __init__(s, c=64):
        super().__init__(); s.conv1 = nn.Conv2d(c, c, 3, 1, 1); s.conv2 = nn.Conv2d(c, c, 3, 1, 1)
    def forward(s, x): return x + s.conv2(F.relu(s.conv1(x)))

class RBs(nn.Module):
    def __init__(s, ci, c=64, n=15):
        super().__init__(); s.main = nn.Sequential(nn.Conv2d(ci, c, 3, 1, 1), nn.LeakyReLU(0.1), nn.Sequential(*[RB(c) for _ in range(n)]))
    def forward(s, x): return s.main(x)

class CM(nn.Module):
    def __init__(s, ci, co, act=True):
        super().__init__(); s.conv = nn.Conv2d(ci, co, 7, 1, 3); s.act = act
    def forward(s, x):
        x = s.conv(x); return F.relu(x) if s.act else x

class SpyBasic(nn.Module):
    def __init__(s):
        super().__init__(); s.basic_module = nn.Sequential(CM(8, 32), CM(32, 64), CM(64, 32), CM(32, 16), CM(16, 2, False))
    def forward(s, x): return s.basic_module(x)

class SPyNet(nn.Module):
    def __init__(s):
        super().__init__(); s.basic_module = nn.ModuleList([SpyBasic() for _ in range(6)])
        s.register_buffer("mean", torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1)); s.register_buffer("std", torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1))
    def forward(s, ref, supp):
        n, _, h, w = ref.shape
        ref = [(ref - s.mean) / s.std]; supp = [(supp - s.mean) / s.std]
        for _ in range(5):
            ref.append(F.avg_pool2d(ref[-1], 2, 2)); supp.append(F.avg_pool2d(supp[-1], 2, 2))
        ref = ref[::-1]; supp = supp[::-1]
        flow = ref[0].new_zeros(n, 2, h // 32, w // 32)
        for l in range(6):
            up = flow if l == 0 else F.interpolate(flow, scale_factor=2, mode="bilinear", align_corners=True) * 2.0
            flow = up + s.basic_module[l](torch.cat([ref[l], warp(supp[l], up, border=True), up], 1))
        return flow

class Align(nn.Module):
    def __init__(s, c=64, dg=16):
        super().__init__()
        s.weight = nn.Parameter(torch.zeros(c, 2 * c, 3, 3)); s.bias = nn.Parameter(torch.zeros(c))
        s.conv_offset = nn.Sequential(nn.Conv2d(3 * c + 4, c, 3, 1, 1), nn.LeakyReLU(0.1), nn.Conv2d(c, c, 3, 1, 1), nn.LeakyReLU(0.1), nn.Conv2d(c, c, 3, 1, 1), nn.LeakyReLU(0.1), nn.Conv2d(c, 27 * dg, 3, 1, 1))
    def forward(s, x, extra, f1, f2):
        out = s.conv_offset(torch.cat([extra, f1, f2], 1))
        o1, o2, m = torch.chunk(out, 3, 1)
        off = 10 * torch.tanh(torch.cat((o1, o2), 1))
        a, b = torch.chunk(off, 2, 1)
        a = a + f1.flip(1).repeat(1, a.size(1) // 2, 1, 1); b = b + f2.flip(1).repeat(1, b.size(1) // 2, 1, 1)
        return torchvision.ops.deform_conv2d(x, torch.cat([a, b], 1), s.weight, s.bias, 1, 1, 1, torch.sigmoid(m))

class PSP(nn.Module):
    def __init__(s, ci, co):
        super().__init__(); s.upsample_conv = nn.Conv2d(ci, co * 4, 3, 1, 1)
    def forward(s, x): return F.pixel_shuffle(s.upsample_conv(x), 2)

ORDER = ["backward_1", "forward_1", "backward_2", "forward_2"]

class Net(nn.Module):
    def __init__(s, c=64, nb=15):
        super().__init__(); s.c = c
        s.spynet = SPyNet()
        s.feat_extract = nn.Sequential(nn.Conv2d(3, c, 3, 2, 1), nn.LeakyReLU(0.1), nn.Conv2d(c, c, 3, 2, 1), nn.LeakyReLU(0.1), RBs(c, c, 5))
        s.deform_align = nn.ModuleDict({m: Align(c) for m in ORDER})
        s.backbone = nn.ModuleDict({m: RBs((2 + i) * c, c, nb) for i, m in enumerate(ORDER)})
        s.reconstruction = RBs(5 * c, c, 5)
        s.upsample1 = PSP(c, c); s.upsample2 = PSP(c, 64); s.conv_hr = nn.Conv2d(64, 64, 3, 1, 1); s.conv_last = nn.Conv2d(64, 3, 3, 1, 1)
    def step(s, name, cur, others, prev1, prev2, f1, f2prev, i):
        """one recurrent step of one branch"""
        if i > 0:
            c1 = warp(prev1, f1)
            n2 = torch.zeros_like(prev1); fl2 = torch.zeros_like(f1); c2 = torch.zeros_like(c1)
            if i > 1:
                n2 = prev2; fl2 = f1 + warp(f2prev, f1); c2 = warp(n2, fl2)
            p = s.deform_align[name](torch.cat([prev1, n2], 1), torch.cat([c1, cur, c2], 1), f1, fl2)
        else:
            p = torch.zeros_like(cur)
        return p + s.backbone[name](torch.cat([cur] + others + [p], 1))
    def upsample(s, x, fs):
        h = s.reconstruction(torch.cat(fs, 1))
        h = F.leaky_relu(s.upsample1(h), 0.1); h = F.leaky_relu(s.upsample2(h), 0.1); h = F.leaky_relu(s.conv_hr(h), 0.1)
        return s.conv_last(h) + x
    def forward(s, lq):  # (T,3,H,W)
        T = lq.shape[0]
        lr = F.interpolate(lq, scale_factor=0.25, mode="bicubic")
        spatial = s.feat_extract(lq)
        fb = s.spynet(lr[:-1], lr[1:]); ff = s.spynet(lr[1:], lr[:-1])
        feats = {}
        for name in ORDER:
            back = name.startswith("backward"); order = range(T - 1, -1, -1) if back else range(T); fl = fb if back else ff
            out = [None] * T; hist = []; prevflow = None
            for i, t in enumerate(order):
                f1 = None if i == 0 else (fl[t:t + 1] if back else fl[t - 1:t])
                y = s.step(name, spatial[t:t + 1], [feats[k][t] for k in feats], hist[-1] if i > 0 else None, hist[-2] if i > 1 else None, f1, prevflow, i)
                hist.append(y); out[t] = y; prevflow = f1
            feats[name] = out
        return torch.cat([s.upsample(lq[t:t + 1], [spatial[t:t + 1]] + [feats[k][t] for k in ORDER]) for t in range(T)])

def load(path):
    sd = torch.load(path, map_location="cpu", weights_only=True)
    sd = sd.get("state_dict", sd)
    pre = "generator_ema." if any(k.startswith("generator_ema.") for k in sd) else "generator."
    g = {k[len(pre):]: v for k, v in sd.items() if k.startswith(pre)}
    net = Net(); missing = net.load_state_dict(g, strict=False)
    return net.eval(), missing, pre
