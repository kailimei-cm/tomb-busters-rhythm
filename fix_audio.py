import re

with open('game_standalone.html', 'r', encoding='utf-8') as f:
    html = f.read()

# 用多种方式找 base64 MP3
b64 = None
for pattern in [
    r"data:audio/mp3;base64,([A-Za-z0-9+/=]{10000,})",
    r"mp3Base64\s*=\s*'([A-Za-z0-9+/=]{10000,})'",
    r"b64\s*=\s*'([A-Za-z0-9+/=]{10000,})'",
    r"'([A-Za-z0-9+/=]{500000,})'",
]:
    m = re.search(pattern, html)
    if m:
        b64 = m.group(1)
        print(f"Found b64 via: {pattern[:60]}...")
        break

if not b64:
    # Last resort: find the longest base64-like string
    matches = re.findall(r"'([A-Za-z0-9+/=]{100000,})'", html)
    if matches:
        b64 = max(matches, key=len)
        print(f"Found via longest match: {len(b64)} chars")
    matches2 = re.findall(r'"([A-Za-z0-9+/=]{100000,})"', html)
    if matches2:
        candidate = max(matches2, key=len)
        if not b64 or len(candidate) > len(b64):
            b64 = candidate
            print(f"Found via double-quote match: {len(b64)} chars")

if not b64:
    print("CANNOT FIND MP3 BASE64. Checking file...")
    print(html[:2000])
    exit(1)

print(f"MP3 b64: {len(b64)} chars")

new_fn = '''async function loadAudio() {
  var dbg = document.getElementById("cam-status");
  if (dbg) { dbg.style.display = "block"; dbg.textContent = "Decoding audio..."; }
  var b64chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var lookup = {}; for (var i = 0; i < 64; i++) lookup[b64chars[i]] = i;
  var len = B64LEN; while (len > 0 && B64STR[len-1] === "=") len--;
  var outLen = Math.floor(len * 3 / 4);
  var bytes = new Uint8Array(outLen); var pos = 0;
  for (var i = 0; i < len; i += 4) {
    var n = (lookup[B64STR[i]] << 18) | (lookup[B64STR[i+1]] << 12);
    if (i + 2 < len) n |= (lookup[B64STR[i+2]] << 6);
    if (i + 3 < len) n |= lookup[B64STR[i+3]];
    bytes[pos++] = (n >> 16) & 255;
    if (i + 2 < len) bytes[pos++] = (n >> 8) & 255;
    if (i + 3 < len) bytes[pos++] = n & 255;
  }
  if (dbg) dbg.textContent = "Creating AudioContext...";
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (dbg) dbg.textContent = "Decoding " + (outLen/1024).toFixed(0) + "KB...";
  audioBuf = await audioCtx.decodeAudioData(bytes.buffer);
  audioReady = true;
  if (dbg) dbg.textContent = "Audio ready!";
  var b = document.getElementById("btn-start"); if (b) b.textContent = "START";
}'''
new_fn = new_fn.replace('B64STR', '"' + b64 + '"').replace('B64LEN', str(len(b64)))

# 找到 loadAudio 函数并替换
old_start = html.find('async function loadAudio()')
if old_start < 0:
    print("loadAudio not found, searching for loadAudio...")
    old_start = html.find('function loadAudio()')

depth = 0; end = old_start
for i in range(old_start, len(html)):
    if html[i] == '{': depth += 1
    elif html[i] == '}':
        depth -= 1
        if depth == 0 and i > old_start + 50:
            end = i + 1; break

html = html[:old_start] + new_fn + html[end:]
print(f"loadAudio replaced (pos {old_start}-{end})")

# 修复 startGame
old = 'if (!audioReady || !audioBuf) {'
if old in html:
    html = html.replace(old,
        'if (!audioCtx) { try { await loadAudio(); } catch(e) { alert("Audio init failed: "+e.message); return; } }\n' +
        '  if (!audioBuf) { alert("Audio still decoding..."); return; }\n' +
        '  if (audioCtx.state === "suspended") { await audioCtx.resume(); }\n' +
        '  audioReady = true;\n' +
        '  if (!audioReady || !audioBuf) {')
    print("startGame fixed")
else:
    print("startGame check not found, searching...")
    idx = html.find('function startGame')
    if idx > 0:
        print(html[idx:idx+500])

with open('game_standalone.html', 'w', encoding='utf-8') as f:
    f.write(html)
print(f"Saved: {len(html)/1024:.0f}KB")

import shutil
shutil.copy('game_standalone.html', 'index.html')
print("Done!")