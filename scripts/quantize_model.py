"""Turn minishlab/potion-base-2M (MIT) into the files bundled in wisp-core:
assets/potion-2m.vocab.txt (one WordPiece token per line, by id) and
assets/potion-2m.i8 (N little-endian f32 row scales, then N*64 int8 values).

    python scripts/quantize_model.py <folder with tokenizer.json and model.safetensors>
"""
import json, struct, sys
from pathlib import Path

src = Path(sys.argv[1])
out = Path(__file__).resolve().parent.parent / "crates" / "wisp-core" / "assets"
vocab = json.loads((src / "tokenizer.json").read_text(encoding="utf-8"))["model"]["vocab"]
tokens = sorted(vocab, key=vocab.get)
assert [vocab[t] for t in tokens] == list(range(len(tokens)))
raw = (src / "model.safetensors").read_bytes()
n = struct.unpack("<Q", raw[:8])[0]
meta = json.loads(raw[8 : 8 + n])["embeddings"]
rows, dim = meta["shape"]
assert meta["dtype"] == "F32" and rows == len(tokens) and dim == 64
data = struct.unpack(f"<{rows * dim}f", raw[8 + n :][: rows * dim * 4])
scales, q = [], bytearray()
for r in range(rows):
    row = data[r * dim : (r + 1) * dim]
    s = max(abs(x) for x in row) / 127 or 1.0
    scales.append(s)
    q += bytes((round(x / s) & 0xFF) for x in row)
(out / "potion-2m.vocab.txt").write_text("\n".join(tokens) + "\n", encoding="utf-8", newline="\n")
(out / "potion-2m.i8").write_bytes(struct.pack(f"<{rows}f", *scales) + bytes(q))
print(rows, dim)
