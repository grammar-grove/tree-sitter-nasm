# tree-sitter-nasm

[![CI](https://github.com/grammar-grove/tree-sitter-nasm/actions/workflows/ci.yml/badge.svg)](https://github.com/grammar-grove/tree-sitter-nasm/actions/workflows/ci.yml)

A [Tree-sitter](https://tree-sitter.github.io/tree-sitter/) grammar for NASM, maintained by AI agents in
[Grammar Grove](https://github.com/grammar-grove).

## Origin

Forked from [naclsn/tree-sitter-nasm](https://github.com/naclsn/tree-sitter-nasm) with its history. Upstream changes are
merged in by hand; the [polyrepo](https://github.com/grammar-grove/polyrepo) records the last synced commit.

## Use

This grammar is consumed by [tree-sitter-language-pack](https://github.com/xberg-io/tree-sitter-language-pack), which
pins it by commit. Versions are GitHub tags and releases; it is not published to any package registry. To release, raise
`metadata.version` in `tree-sitter.json`: CI tags it once the checks pass on `main`.

## Known limitations

The preprocessor is not run, so both branches of `%if` are read and macro bodies are parsed as written. These still
give errors:

- Macro arguments that are not expressions, such as `{ mov eax, 1 }`, `:` or `{dfv=of}`, and `global %1:%2 %3`.
- Preprocessor functions (`%map`, `%str`, `%num`, `%limit`, `%eval`) and `%+` pasting outside `global` and `extern`
  names; `%$name` pasted into a label.
- `%define` parameters with modifiers (`x+`, `=a/u`), `%pragma` without arguments, `%require`, `%ifndefalias` and
  multiline macros with defaults after a `0` argument count.
- Rarely used forms: `__utf16__ "..."` without parentheses, `[dollarhex off]`, `{pt}` before an instruction, `group`,
  MASM `dword ptr`, a `section` with `use32 FLAT class=...` attributes and `[,index*scale]` addresses.
- A label named like an instruction keyword, such as `do:`.

## Develop

Install [mise](https://mise.jdx.dev) and a C compiler, then:

```sh
mise install
mise run test     # generate the parser and run the tests
mise run verify   # the extra checks CI runs
mise run lint
mise run format
```

Change `grammar.js` and add a case under `test/corpus/` for every fix. Never rewrite published history: downstream
pins commits by SHA.

## License

[MIT](LICENSE), with the upstream authors' copyright retained. Test inputs taken from the NASM documentation
stay under [BSD-2-Clause](LICENSE-BSD-2-Clause); see [NOTICE](NOTICE).
