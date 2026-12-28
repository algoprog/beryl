# SPDX-License-Identifier: AGPL-3.0
"""FlashVSR+ Turbo -> the one file that beryl-redraw reads (src/redraw/net.h).

What never changes is worked out beforehand: the fixed prompt, the one time step, and enlarging as a part of the decoder's convolutions. The large
matrices are in 8 bits, in groups of 64 numbers, everything else is in 16. The weights are in the order in which they are used, each stage of the
network on memory pages of its own: so the file is used where it lies, and macOS can put away what is not in use.

    python convert_flashvsr.py FOLDER posi_prompt.pth flashvsr-plus-turbo-8bit.safetensors

FOLDER has dit.safetensors, lq_proj_in.safetensors and TCDecoder.ckpt of the preset "turbo" (huggingface.co/ruchangyao/FlashVSR_plus); posi_prompt.pth
is in the folder prompt_tensor of github.com/OpenImagingLab/FlashVSR_Plus.
"""
import json, math, os, struct, sys
import mlx.core as mx, numpy as np, torch
from safetensors import safe_open

PAGE = 16384; F = torch.nn.functional; SRC, PROMPT, OUT = sys.argv[1:4]

def half(name, t):
    a = np.ascontiguousarray(t.float().numpy().astype(np.float16)); assert np.isfinite(a).all(), name; return a
def places(k):  # a convolution over four pictures and 3 x 3 places, as nine matrices: places x out x (four pictures x in)
    return torch.stack([k[:, :, t, y, x] for y in range(3) for x in range(3) for t in range(4)]).reshape(9, 4, *k.shape[:2]).permute(0, 2, 1, 3).reshape(9, k.shape[0], 4 * k.shape[1])
def joined(first, last, times):
    """Every pixel twice, then 1 x 1 (`first`), then 3 x 3 (`last`) for each of `times` pictures: as one 3 x 3 at the small size. (times, 4 C, 3, 3, in)"""
    K, G = half('', last).astype(np.float32), half('', first).astype(np.float32)[:, 0, 0]; C = G.shape[0] // times; out = np.zeros((times, 2, 2, K.shape[0], 3, 3, G.shape[1]), np.float32)
    for t in range(times):
        k = np.einsum('oyxc,ci->oyxi', K, G[t * C:(t + 1) * C])
        for a in (0, 1):
            for b in (0, 1):
                for y in range(3):
                    for x in range(3): out[t, a, b, :, (a + y - 1) // 2 + 1, (b + x - 1) // 2 + 1] += k[:, y, x]
    return torch.from_numpy(out.reshape(times, 4 * K.shape[0], 3, 3, -1))

parts = {}  # name: (kind, shape, a function that gives its bytes)
def add(name, shape, get, small=False):
    if name.endswith('.weight') and not name.startswith('dec.') and math.prod(shape) > 1e6 and not small:
        def eight(i): r = mx.quantize(mx.array(half(name, get())).astype(mx.float32), group_size=64, bits=8); return np.array(r[i] if i == 0 else r[i].astype(mx.float16)).tobytes()
        *n, c = shape; parts[name] = ('U32', (*n, c // 4), lambda: eight(0)); parts[name[:-6] + 'scales'] = ('F16', (*n, c // 64), lambda: eight(1)); parts[name[:-6] + 'biases'] = ('F16', (*n, c // 64), lambda: eight(2))
    else: parts[name] = ('F16', tuple(shape), lambda: half(name, get()).tobytes())

with safe_open(f'{SRC}/dit.safetensors', 'pt') as d, safe_open(f'{SRC}/lq_proj_in.safetensors', 'pt') as p:
    dec = torch.load(f'{SRC}/TCDecoder.ckpt', map_location='cpu', weights_only=True); g = d.get_tensor; line = lambda x, n: F.linear(x, g(n + '.weight').float(), g(n + '.bias').float())
    e = torch.outer(torch.tensor([1000.0], dtype=torch.float64), 10000.0 ** (-torch.arange(128, dtype=torch.float64) / 128)); e = torch.cat([e.cos(), e.sin()], -1).float()  # the time step is always 1000
    time = line(F.silu(line(e, 'time_embedding.0')), 'time_embedding.2'); mod = line(F.silu(time), 'time_projection.1').reshape(6, 1536)
    c = torch.load(PROMPT, map_location='cpu', weights_only=True)[0].float(); assert c.shape == (512, 4096) and (c[61:] == 0).all() and not (c[60] == 0).all()  # 61 words, then 451 empty ones that are the same and count as one
    words = line(F.gelu(line(c[:62], 'text_embedding.0'), approximate='tanh'), 'text_embedding.2')
    for i, n in ((1, 2048), (2, 3072)):
        s = p.get_slice(f'conv{i}.weight').get_shape(); add(f'proj.conv{i}.weight', (9, s[0], 4 * s[1]), lambda i=i: places(p.get_tensor(f'conv{i}.weight'))); add(f'proj.conv{i}.bias', (s[0],), lambda i=i: p.get_tensor(f'conv{i}.bias')); add(f'proj.norm{i}', (s[0],), lambda i=i, n=n: p.get_tensor(f'norm{i}.weight').reshape(-1) * math.sqrt(n))
    add('proj.out.weight', (1536, 3072), lambda: p.get_tensor('linear_layers.0.weight')); add('proj.out.bias', (1536,), lambda: p.get_tensor('linear_layers.0.bias'))
    add('patch.weight', (1536, 64), lambda: g('patch_embedding.weight').reshape(1536, 64)); add('patch.bias', (1536,), lambda: g('patch_embedding.bias')); add('context', (62, 1536), lambda: words)
    for b in range(30):
        s, o = f'blocks.{b}.', f'b{b}.'; add(o + 'mod', (6, 1536), lambda s=s: g(s + 'modulation')[0] + mod)
        for a in ('self', 'cross'):
            for q in 'qkvo':
                for k, n in (('weight', (1536, 1536)), ('bias', (1536,))): add(f'{o}{a}.{q}.{k}', n, lambda n=f'{s}{a}_attn.{q}.{k}': g(n))
            for q in 'qk': add(f'{o}{a}.norm_{q}', (1536,), lambda n=f'{s}{a}_attn.norm_{q}.weight': g(n))
        for k in ('weight', 'bias'): add(f'{o}norm.{k}', (1536,), lambda n=f'{s}norm3.{k}': g(n))
        for a, n, m in (('up', 'ffn.0', (8960, 1536)), ('down', 'ffn.2', (1536, 8960))): add(f'{o}{a}.weight', m, lambda n=f'{s}{n}.weight': g(n)); add(f'{o}{a}.bias', m[:1], lambda n=f'{s}{n}.bias': g(n))
    add('head.mod', (2, 1536), lambda: g('head.modulation')[0] + time); add('head.weight', (64, 1536), lambda: g('head.proj.weight')); add('head.bias', (64,), lambda: g('head.proj.bias'))
    dec = {k.replace('decoder.', 'dec.'): v.permute(0, 2, 3, 1) if v.ndim == 4 else v for k, v in dec.items()}
    for n, a, b, times in (('u1', 9, 10, 1), ('u2', 15, 16, 2), ('u3', 21, 22, 2)):
        k = joined(dec.pop(f'dec.{a}.conv.weight'), dec.pop(f'dec.{b}.weight'), times)
        for t in range(times): add(f'dec.{n}.{t}', k[t].shape, lambda t=k[t]: t)
    for n, v in dec.items(): add(n, v.shape, lambda v=v: v)

    size = lambda n: {'U32': 4, 'F16': 2}[parts[n][0]] * math.prod(parts[n][1]); stage = lambda n: 0 if n.split('.')[0] in ('proj', 'patch', 'context') else 31 if n.split('.')[0] in ('head', 'dec') else 1 + int(n.split('.')[0][1:])
    head, at, order = {'__metadata__': {'format': 'mlx', 'model': 'FlashVSR+ Turbo, 8 bit', 'license': 'Apache-2.0'}}, 0, []
    for s in range(32):
        for n in sorted((n for n in parts if stage(n) == s), key=lambda n: (parts[n][0] != 'U32', size(n) % 4, n)): head[n] = {'dtype': parts[n][0], 'shape': list(parts[n][1]), 'data_offsets': [at, at + size(n)]}; at += size(n); order.append(n)
        if fill := -at % PAGE: head[f'_{s}'] = {'dtype': 'U8', 'shape': [fill], 'data_offsets': [at, at + fill]}; at += fill; order.append(fill)
    h = json.dumps(head, separators=(',', ':')).encode(); h += b' ' * (-(len(h) + 8) % PAGE)
    with open(OUT + '.part', 'wb') as o:
        o.write(struct.pack('<Q', len(h)) + h)
        for n in order: b = bytes(n) if isinstance(n, int) else parts[n][2](); assert isinstance(n, int) or len(b) == size(n), n; o.write(b)
os.replace(OUT + '.part', OUT); print(f'{OUT}: {os.path.getsize(OUT)} bytes')
