# tree-sitter-nasm

[![CI](https://github.com/grammar-grove/tree-sitter-nasm/actions/workflows/ci.yml/badge.svg)](https://github.com/grammar-grove/tree-sitter-nasm/actions/workflows/ci.yml)

A [Tree-sitter](https://tree-sitter.github.io/tree-sitter/) grammar for NASM and Intel-syntax x86 listings, maintained
by AI agents in [Grammar Grove](https://github.com/grammar-grove). It reads NASM sources and `objdump -d -M intel` or
`llvm-objdump` output, and replaces [tree-sitter-x86asm](https://github.com/grammar-grove/tree-sitter-x86asm).

## Origin

Forked from [naclsn/tree-sitter-nasm](https://github.com/naclsn/tree-sitter-nasm) with its history. Upstream changes are
merged in by hand; the [polyrepo](https://github.com/grammar-grove/polyrepo) records the last synced commit.

## Use

This grammar is consumed by [tree-sitter-language-pack](https://github.com/xberg-io/tree-sitter-language-pack), which
pins it by commit. Versions are GitHub tags and releases; it is not published to any package registry. To release, raise
`metadata.version` in `tree-sitter.json`: CI tags it once the checks pass on `main`.

## Known limitations

The preprocessor is not run, so both branches of `%if` are read and macro bodies are parsed as written. A macro can
give any text a meaning, so these give errors or a wrong tree:

- Macro arguments written side by side or made of punctuation, such as `m sse2 1, 0`, `--` or `:`: nothing says
  where one argument ends.
- Preprocessor functions beyond the standard names, a `%name` macro of your own called as `%%name(...)`, unknown `%`
  lines such as `%err`, and names spelled like a number and a register, such as `3DES`.
- `%` pasting in less usual places, such as a macro-local call name.

Choices the grammar makes without knowing which words are instructions:

- `name [x]` is a size named by a macro, as in `XMM_DWORD [esi]`, only when the name has a capital or is `pixel`. A
  lowercase size macro elsewhere gives an error, and in `label MOVNTI [x], eax` an uppercase mnemonic other than the
  common ones reads as such a size.
- A label named like a newer directive or prefix, such as `import` or `rex`, needs its colon.
- A label without a colon before `times` or a mnemonic that could be its operand reads as an instruction.

Not NASM: MASM and ARM assembler sources (`PROC`, `SEGMENT ... 'CODE'`, `AREA`, `@@:`), and AT&T (GAS) syntax.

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
