# The README demo GIF (docs/demo.gif), from the synthetic demo only.
# Make it from the repo root with: vhs docs/demo.tape   (needs vhs: brew install vhs)
# The setup is hidden: `pnpm demo` prints absolute paths, which must not appear in a public GIF.

Output docs/demo.gif

Set Shell "bash"
Set FontSize 14
Set Width 1400
Set Height 720
Set Padding 16
Set TypingSpeed 40ms
Env PS1 "$ "

Hide
Type "pnpm -s build && pnpm -s demo >/dev/null && cd .bake-verify/demo-project && alias bake-verify='node ../../dist/cli/index.js' && clear"
Enter
Sleep 10s
Show

Type "bake-verify assess"
Enter
Sleep 3s

Type "bake-verify ingest results/run-* | tail -2"
Enter
Sleep 4s

Type "bake-verify flaky | head -6"
Enter
Sleep 4s

Type "bake-verify select --base HEAD~1"
Enter
Sleep 3s

Type "bake-verify report audit --format pdf --force"
Enter
Sleep 15s
