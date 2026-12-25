/// <reference path="node_modules/tree-sitter-cli/dsl.d.ts" />
// The assembler directives, each the body of its user form and of its bracketed primitive form.
const DIRECTIVES = {
  export: ($) =>
    seq(
      choice(ci("EXPORT"), ci("IMPORT"), ci("UPPERCASE")),
      repeat(field("name", choice($.word, $.preproc_expression))),
    ),
  group: ($) => seq(ci("GROUP"), repeat1(field("name", choice($.word, $.preproc_expression)))),
  target: ($) =>
    choice(
      seq(ci("BITS"), field("target", choice(/[0-9]+/, $.preproc_expression))), // '16', '32', '64'
      ci("USE16"),
      ci("USE32"),
    ),
  // `default rel, fs:abs, gs:rel`
  defaults: ($) =>
    seq(
      ci("DEFAULT"),
      repeatSep1(
        seq(
          optional(seq(choice(ci("FS"), ci("GS")), ":")),
          choice(...["REL", "ABS", "BND", "NOBND"].map(ci), $.preproc_expression),
        ),
        ",",
      ),
    ),
  sections: ($) =>
    seq(
      choice(...["SECTION", "SEGMENT"].map(ci)),
      field("name", choice(alias($._section_name, $.word), $.preproc_expression, $.string_literal)),
      // `section .text %+ suffix`
      optional(seq("%+", choice($.word, $.preproc_expression))),
      optional(field("properties", $.assembl_directive_sections_properties)),
    ),
  absolute: ($) =>
    seq(
      ci("ABSOLUTE"),
      $._expression, // critical_expression
    ),
  symbols: ($) =>
    seq(
      // YYY: grouping all 4 is a bit hacky as they do not have the exact same syntax apparently (e.g. see 7.9)
      choice(...["EXTERN", "REQUIRED", "GLOBAL", "STATIC"].map(ci)),
      repeatSep1(
        seq(
          field(
            "name",
            choice($.word, $.preproc_expression, $.call_syntax_expression, alias($._pasted_name, $.binary_expression)),
          ),
          optional(field("extension", alias(seq(":", /[^,;\r\n]+/), $.symbol_extension))),
        ),
        ",",
      ),
    ),
  common: ($) =>
    seq(
      ci("COMMON"),
      field("name", $.word),
      field("value", $._expression), // critical_expression
      optional(field("extension", alias(seq(":", /[^,;\r\n]+/), $.symbol_extension))),
    ),
  symbolfixes: ($) =>
    seq(choice(...["PREFIX", "GPREFIX", "LPREFIX", "POSTFIX", "GPOSTFIX", "LPOSTFIX"].map(ci)), field("name", $.word)),
  cpu: ($) =>
    seq(
      ci("CPU"),
      // '8086', '186', '286', '386', '486', '586', 'PENTIUM', '686', 'PPRO', 'P2', 'P3', 'KATMAI', 'P4', 'WILLAMETTE', 'PRESCOTT', 'X64', 'IA64' [... 16 more]
      repeatSep1(
        field("dependency", choice(alias(/[-0-9A-Z_a-z]+/, $.cpu_instruction_set), $.preproc_expression)),
        ",",
      ),
    ),
  floathandling: ($) =>
    seq(
      ci("FLOAT"),
      choice(...["DAZ", "NODAZ", "NEAR", "UP", "DOWN", "ZERO", "DEFAULT"].map(ci), $.preproc_expression),
    ),
  org: ($) =>
    seq(
      ci("ORG"),
      $._expression, // critical_expression
    ),
  sectalign: ($) => seq(ci("SECTALIGN"), choice(ci("ON"), ci("OFF"), /[0-9]+/, $.preproc_expression)),
  // `[WARNING]`, `[MAP]`, `[SAFESEH]` and `[DOLLARHEX]` have no user form.
  safeseh: ($) => seq(ci("SAFESEH"), field("name", choice($.word, $.preproc_expression))),
  dollarhex: (_) => seq(ci("DOLLARHEX"), choice(ci("ON"), ci("OFF"))),
  warning: (_) =>
    seq(
      ci("WARNING"),
      choice(
        /[-*+]\w[-\w]+/, // 'all', 'bad-pragma', 'bnd', 'environment', 'float', 'float-denorm', 'float-overflow', 'float-toolong', 'float-underflow', 'hle', 'label', 'label-orphan', 'label-redef', 'label-redef-late', 'lock', 'macro', 'macro-defaults', 'macro-params', 'macro-params-legacy'
        ci("PUSH"),
        ci("POP"),
      ),
    ),
  map: ($) =>
    seq(
      ci("MAP"),
      optional(choice(...["ALL", "BRIEF", "SECTIONS", "SEGMENTS", "SYMBOLS"].map(ci))),
      field("filename", $.word), // no, it is not quoted
    ),
};

const PRIMITIVE_ONLY = ["warning", "map", "safeseh", "dollarhex"];
const USER_DIRECTIVES = Object.keys(DIRECTIVES).filter((name) => !PRIMITIVE_ONLY.includes(name));
const RESERVE = ["RESB", "RESW", "RESD", "RESQ", "REST", "RESO", "RESY", "RESZ"];

const DATA = ["DB", "DW", "DD", "DQ", "DT", "DO", "DY", "DZ"];
// Words the grammar reserves elsewhere that sources also use as labels.
const KEYWORD_LABELS = [
  ...DATA,
  ...["ABSOLUTE", "ALIGN", "AT", "BITS", "COMMON", "CPU", "DEFAULT", "EQU", "EXPORT", "FAR", "FLOAT", "GROUP"],
  ...["NEAR", "ORG", "SECTION", "SEGMENT", "SHORT", "STATIC", "STRICT", "TIMES", "WAIT"],
  ...["IMPORT", "UPPERCASE", "DATA16", "DATA32", "ADDR32", "NOTRACK", "REX(\\.[WRXB]+)?"],
];
const SIZES = ["BYTE", "WORD", "DWORD", "QWORD", "TWORD", "OWORD", "YWORD", "ZWORD"];

module.exports = grammar({
  name: "nasm",

  // A newline ends a line, so it is not an extra. ~keep
  extras: ($) => [$.comment, /[ \t\f\v\r]|\\\r?\n/],

  // Tokens that need a look past their end. `_sentinel` marks error recovery. ~keep
  externals: ($) => [$._listing_address, $._machine_code, $._code_address, $._size_macro, $._ptr, $._sentinel],

  conflicts: ($) => [
    [$._sized_condition, $._expression],
    [$._macro_name, $.preproc_expression],
    [$.call_syntax_arguments, $.parenthesized_expression],
    [$.actual_instruction, $._label_name],
    [$._label_name, $.preproc_expression],
    [$.actual_instruction, $.label],
    [$.operand, $._expression],
    [$.__pseudo_instruction_dx_list],
    [$.__pseudo_instruction_dx_atom, $.parenthesized_expression],
    [$._brace_item, $._expression],
    [$.operand],
    [$.operand_prefix],
  ],

  rules: {
    // A fragment of a source may close a conditional it did not open. Only the top level reads that, so that a
    // block's own `%endif` is never taken for it. ~keep
    source_file: ($) => _source_lines($, alias($._stray_endif, $.preproc_exit)),
    _stray_endif: (_) => ci("%ENDIF"),
    body: ($) => seq(_source_lines($), /\r?\n/),

    //#region struc
    struc_declaration_body: ($) =>
      seq(
        repeatSep(
          choice(
            seq(
              optional($.label),
              // `resp 1` and other reserving macros are instructions. ~keep
              optional(choice($.pseudo_instruction_resx, $.pseudo_instruction_alignx_macro, $.actual_instruction)),
            ),
            $._preproc_directive,
          ),
          /\r?\n/,
        ),
        /\r?\n/,
      ),
    struc_declaration: ($) =>
      seq(
        ci("STRUC"),
        field("name", $.word),
        // the offset of the first field, `struc frame, -40`
        optional(seq(",", $._expression)),
        /\r?\n/,
        field("body", $.struc_declaration_body),
        ci("ENDSTRUC"),
      ),

    struc_instance_body: ($) =>
      seq(
        repeatSep(
          choice(
            seq(optional($.label), optional(seq(ci("AT"), $.word, optional(seq(",", $.pseudo_instruction_dx))))),
            $._preproc_directive,
          ),
          /\r?\n/,
        ),
        /\r?\n/,
      ),
    struc_instance: ($) =>
      seq(ci("ISTRUC"), field("name", $.word), /\r?\n/, field("body", $.struc_instance_body), ci("IEND")),
    //#endregion struc

    // using this (rather than eg. `choice(optional(..), optional(..))`) is to avoid matching empty string
    // ends up the same as `source_line` is used inside an `optional` (see `source_lines`)
    source_line: ($) => choice($.label, $.instruction, seq($.label, $.instruction)),

    //#region listing
    // Disassembler output, as of `objdump -d -M intel`, around the instructions. ~keep
    _listing: ($) =>
      choice($.listing_line, $.listing_symbol, $.listing_section, $.listing_header, $.listing_skip, $.shell_command),
    listing_line: ($) =>
      seq(
        field("address", alias($._listing_address, $.listing_address)),
        ":",
        optional(field("bytes", alias($._machine_code, $.machine_code))),
        optional($.source_line),
      ),
    // `0000000000001139 <main>:`
    listing_symbol: ($) =>
      seq(
        field("address", alias($._listing_address, $.listing_address)),
        "<",
        field("name", alias(token.immediate(/([^>\n]|>+([^>:\n]|::))+/), $.symbol_name)),
        token.immediate(">"),
        ":",
      ),
    listing_section: ($) => seq("Disassembly of section ", field("name", alias(/[^:\r\n]+/, $.word)), ":"),
    // `a.out:     file format elf64-x86-64`. No quotes, so that a string saying the same stays data. ~keep
    listing_header: (_) => /[^ \t\n;#"'`][^\n;#"'`]*:[ \t]+file format [^\r\n;#"'`]+/,
    listing_skip: (_) => "...",
    shell_command: (_) => token(/\$[ \t]+[^\r\n]*/),
    // The target of a branch in a disassembly: bare hexadecimal and the symbol it falls in. ~keep
    code_reference: ($) =>
      seq(
        field("address", alias($._code_address, $.listing_address)),
        field("symbol", alias(token(/<[^\r\n]*>/), $.symbol_annotation)),
      ),
    //#endregion listing

    //#region preproc_directive
    _preproc_directive: ($) =>
      choice(
        $.preproc_def,
        $.preproc_function_def,
        $.preproc_undef,
        $.preproc_alias,
        $.preproc_multiline_macro,
        $.preproc_multiline_unmacro,
        $.preproc_if,
        $.preproc_rotate,
        $.preproc_rep_loop,
        $.preproc_include,
        $.preproc_pathsearch,
        $.preproc_depend,
        $.preproc_use,
        $.preproc_push,
        $.preproc_pop,
        $.preproc_repl,
        $.preproc_arg,
        $.preproc_stacksize,
        $.preproc_local,
        $.preproc_reporting,
        $.preproc_pragma,
        $.preproc_line,
        $.preproc_clear,
        $.preproc_require,
        $.preproc_exit,
      ),
    preproc_require: ($) => seq(ci("%REQUIRE"), field("path", choice($.string_literal, $.word))),

    // A `%define` name may be context-local (`%$name`) or macro-local (`%%name`).
    _macro_name: ($) =>
      choice($.word, alias($._local_name, $.word), alias($._pasted_parameter, $.word), $.preproc_expression),
    _local_name: ($) => /%(\$+|%)?[A-Za-z._?]([A-Za-z0-9_$#@~.?]|%[0-9]+|%\$+[A-Za-z_.?])*/,

    preproc_def: ($) =>
      seq(
        choice(
          ...[
            "%DEFINE",
            "%IDEFINE",
            "%XDEFINE",
            "%DEFSTR",
            "%IDEFSTR",
            "%DEFTOK",
            "%IDEFTOK",
            "%DEFALIAS",
            "%IDEFALIAS",
            "%STRCAT",
            "%STRLEN",
            "%SUBSTR",
            "%ASSIGN",
            "%IASSIGN",
          ].map(ci),
        ),
        field("name", $._macro_name),
        // No definition is valid as well; the newline stays with the line. ~keep
        optional(
          seq(
            token.immediate(/[^(;\r\n]/), // hack to get preproc_function_def over preproc_def
            field("value", alias(/(\\\r?\n|[^;\r\n])*/, $.preproc_arg)), // expression
          ),
        ),
      ),
    preproc_function_def_parameters: ($) =>
      seq(
        token.immediate("("),
        repeatSep(
          choice(
            // `=a/u`, an evaluated parameter with flags
            seq(optional(/[=&+!\/]+/), $.word, optional(token.immediate("+")), optional(token.immediate(/\/[a-z]+/))),
            /[=&+!\/]+/,
          ),
          ",",
        ),
        optional(","),
        ")",
      ),
    preproc_function_def: ($) =>
      seq(
        choice(...["%DEFINE", "%IDEFINE", "%XDEFINE"].map(ci)),
        field("name", $._macro_name),
        field("parameters", $.preproc_function_def_parameters),
        field("value", alias(/(\\\r?\n|[^;\r\n])*/, $.preproc_arg)), // expression
      ),
    preproc_undef: ($) => seq(choice(...["%UNDEF", "%UNDEFALIAS"].map(ci)), field("name", $._macro_name)),
    preproc_alias: ($) =>
      prec(1, seq(choice(...["%ALIASES", "%IFDEFALIAS"].map(ci)), field("name", $.word), field("value", $.word))),
    preproc_multiline_macro_arg_spec: ($) => /[0-9]+(-(\*|[0-9]+))?\+?([ \t]*\.[nN][oO][lL][iI][sS][tT])?/,
    preproc_multiline_macro: ($) =>
      seq(
        choice(...["%MACRO", "%IMACRO"].map(ci)),
        field("name", $._macro_name),
        field("spec", $.preproc_multiline_macro_arg_spec),
        optional(field("default", seq($._macro_default, repeat(seq(",", optional($._macro_default)))))),
        /\r?\n/,
        optional(field("body", $.body)),
        choice(ci("%ENDMACRO"), ci("%ENDM")),
      ),
    // `%ifidni %1, word cs`
    _sized_condition: ($) => prec.right(seq($.operand_prefix, optional(choice($.register, $._expression)))),
    _macro_default: ($) => choice($._expression, $.effective_address),
    preproc_multiline_unmacro: ($) =>
      seq(
        choice(ci("%UNMACRO"), ci("%UNIMACRO")),
        field("name", $._macro_name),
        field("spec", $.preproc_multiline_macro_arg_spec),
      ),
    preproc_if: ($) => {
      function _make_n(base) {
        return "N" + base;
      }
      function _make_if(base) {
        return "%IF" + base;
      }
      function _make_elif(base) {
        return "%ELIF" + base;
      }
      const bases = [
        "",
        "CTX",
        "DEF",
        "DEFALIAS",
        "DIRECTIVE",
        "EMPTY",
        "ENV",
        "FILE",
        "ID",
        "IDN",
        "IDNI",
        "MACRO",
        "NUM",
        "STR",
        "TOKEN",
        "USABLE",
        "USING",
      ];
      const ifs = [...bases.map(_make_if), ...bases.map(_make_n).map(_make_if)];
      const elifs = [...bases.map(_make_elif), ...bases.map(_make_n).map(_make_elif)]; // ifs.map(it => 'EL'+it);
      return seq(
        choice(...ifs.map(ci)),
        _condition($), // preproc_expression? (critical_expression?)
        /\r?\n/,
        optional(field("consequence", $.body)),
        repeat(
          field(
            "alternative",
            seq(
              choice(...elifs.map(ci)),
              _condition($), // preproc_expression? (critical_expression?)
              /\r?\n/,
              optional(field("consequence", $.body)),
            ),
          ),
        ),
        optional(field("alternative", seq(ci("%ELSE"), /\r?\n/, optional(field("consequence", $.body))))),
        ci("%ENDIF"),
      );
    },
    preproc_rotate: ($) =>
      seq(
        ci("%ROTATE"),
        $._expression, // preproc_expression? (critical_expression?)
      ),
    preproc_rep_loop: ($) =>
      seq(
        ci("%REP"),
        field("count", $._expression), // preproc_expression? (critical_expression?)
        /\r?\n/,
        optional(field("body", $.body)),
        ci("%ENDREP"),
      ),
    preproc_exit: (_) => choice(...["%EXITREP", "%EXITMACRO", "%EXITWHILE"].map(ci)),
    preproc_include: ($) => seq(ci("%INCLUDE"), field("path", $.string_literal)),
    preproc_pathsearch: ($) => seq(ci("%PATHSEARCH"), $.word, field("path", $.string_literal)),
    preproc_depend: ($) => seq(ci("%DEPEND"), field("path", $.string_literal)),
    preproc_use: ($) => seq(ci("%USE"), field("path", choice($.string_literal, $.word))),
    preproc_push: ($) => seq(ci("%PUSH"), optional(field("name", $.word))),
    preproc_pop: ($) => seq(ci("%POP"), optional(field("name", $.word))),
    preproc_repl: ($) => seq(ci("%REPL"), optional(field("name", $.word))),
    preproc_arg: ($) => seq(ci("%ARG"), repeatSep1(seq(field("name", $.word), ":", field("size", $.size_hint)), ",")),
    preproc_stacksize: ($) => seq(ci("%STACKSIZE"), choice(...["FLAT", "FLAT64", "LARGE", "SMALL"].map(ci))),
    preproc_local: ($) =>
      seq(ci("%LOCAL"), repeatSep1(seq(field("name", $.word), ":", field("size", $.size_hint)), ",")),
    preproc_reporting: ($) =>
      seq(
        choice(...["%ERROR", "%WARNING", "%FATAL", "%NOTE"].map(ci), /%[ \t]+([eE][rR][rR][oO][rR])/),
        field("message", alias(/(\\\r?\n|.)*/, $.string_literal)), // constant_charstr (not quite)
      ),
    preproc_pragma: ($) =>
      seq(
        ci("%PRAGMA"),
        optional(
          seq(
            field("namespace", choice($.word, $.string_literal)),
            optional(
              seq(
                field("directive", choice($.word, $.preproc_expression)),
                optional(field("argument", alias(/(\\\r?\n|.)+/, $.string_literal))),
              ),
            ),
          ),
        ),
      ),
    preproc_line: ($) =>
      seq(
        ci("%LINE"),
        /[0-9]+(\+[0-9]+)?/,
        optional(field("path", alias(/(\\\r?\n|.)*/, $.string_literal))), // constant_charstr
      ),
    preproc_clear: ($) =>
      seq(
        ci("%CLEAR"),
        optional(choice(...["GLOBAL", "CONTEXT"].map(ci))),
        repeat(choice(...["DEFINE", "DEFALIAS", "ALLDEFINE", "MACRO", "ALL"].map(ci))),
      ),
    //#endregion preproc_directive

    //#region assembl_directive
    _assembl_directive: ($) =>
      choice(
        ...USER_DIRECTIVES.map((name) => $[`assembl_directive_${name}`]),
        ...Object.keys(DIRECTIVES).map((name) =>
          alias($[`_primitive_${name}`], $[`assembl_directive_primitive_${name}`]),
        ),
      ),

    ...Object.fromEntries(USER_DIRECTIVES.map((name) => [`assembl_directive_${name}`, DIRECTIVES[name]])),
    // The primitive form is the directive in brackets, as one node.
    ...Object.fromEntries(
      Object.entries(DIRECTIVES).map(([name, body]) => [`_primitive_${name}`, ($) => seq("[", body($), "]")]),
    ),

    // `%+` joins a name to the expansion that follows it. ~keep
    _pasted_name: ($) => prec.right(seq(field("left", $.word), field("operator", "%+"), field("right", $._expression))),

    // ELF section names such as `.note.GNU-stack` contain hyphens, which `word` excludes.
    // `.text.%1`, and the Mach-O `__SEGMENT,__section`
    _section_name: ($) => token(prec(-5, /\$*[A-Za-z._?]([A-Za-z0-9_$#@~.?-]|%[0-9]+)*(,__[A-Za-z0-9_]+)?/)),

    assembl_directive_sections_properties: ($) =>
      repeat1(seq(/[A-Za-z][A-Za-z0-9_]*/, optional(seq("=", $._expression)))), // 'PROGBITS', 'NOBITS', 'ALIGN='critical_expression, 'START='critical_expression, 'VSTART='critical_expression, 'FOLLOWS='word, 'VFOLLOWS='word
    //#endregion assembl_directive

    //#region source_line
    label: ($) =>
      choice(
        seq($._label_name, ":"),
        // Without a colon, a lone pair of words is an instruction and its operand. ~keep
        prec.dynamic(-1, $._label_name),
        // A label named like a keyword, such as `default:` or `do:`; only the colon tells. ~keep
        seq(field("name", alias(choice(...KEYWORD_LABELS.map(ci)), $.word)), ":"),
        // `EXTN(main):`
        seq(field("name", alias($._macro_call, $.call_syntax_expression)), ":"),
        // `%%done %+ n:`, a name pasted together. ~keep
        seq(
          field("name", choice($.word, $.preproc_expression)),
          repeat1(seq("%+", choice($.word, $.preproc_expression, $.number_literal))),
          ":",
        ),
        // `%1:` and `%%name equ 1`. Without a colon the label ranks low, so that a lone `%2` is an instruction. ~keep
        seq(field("name", $.preproc_expression), ":"),
        prec.dynamic(-3, field("name", $.preproc_expression)),
      ),

    _label_name: ($) =>
      field(
        "name",
        choice(
          $.word,
          seq("%%", token.immediate(/([0-9]+|[A-Za-z._?]([A-Za-z0-9_$#@~.?]|%\$+[A-Za-z_.?])*)/)),
          // A name pasted onto a macro parameter, as in `%1_loop`. ~keep
          alias($._pasted_parameter, $.word),
        ),
      ),

    // #region instruction
    instruction: ($) =>
      choice(
        seq(repeat($.instruction_prefix), choice($.actual_instruction, $._pseudo_instruction)),
        // A prefix may stand on its own line.
        repeat1($.instruction_prefix),
      ),

    instruction_prefix: ($) =>
      choice(
        ...[
          "LOCK",
          "REP",
          "REPE",
          "REPZ",
          "REPNE",
          "REPNZ",
          "DATA16",
          "DATA32",
          "ADDR32",
          "NOTRACK",
          "XACQUIRE",
          "XRELEASE",
          "BND",
          "NOBND",
          "OSP",
          "WAIT",
          /*_address_size:*/ "A16",
          "A32",
          "A64",
          /*_operand_size:*/ "O16",
          "O32",
          "O64",
          /*_segment_register:*/ "CS",
          "DS",
          "SS",
          "ES",
          "FS",
          "GS",
          "\\{REX\\}",
          "\\{EVEX\\}",
          "\\{VEX\\}",
          "\\{VEX2\\}",
          "\\{VEX3\\}",
          "\\{NF\\}",
          "\\{ZU\\}",
          "\\{PT\\}",
          "\\{PN\\}",
          "REX(\\.[WRXB]+)?",
        ].map(ci),
      ),

    // A lone word is both a label and an instruction. Preferring the instruction keeps an
    // incremental reparse identical to a full one.
    actual_instruction: ($) =>
      choice(
        prec.dynamic(
          1,
          seq(
            field("instruction", $.word),
            // APX suffixes, as in `add{nf}` and `ccmpz{dfv=of}`; the default flags may stand apart
            repeat(alias(choice($._instruction_decorator, $._flags_decorator), $.operand_decorator)),
            optional(field("operands", $.operands)),
          ),
        ),
        // `COPY %+ %%w r5, r6`, a macro whose name is pasted together. ~keep
        prec.dynamic(
          -2,
          seq(field("instruction", alias($._pasted_mnemonic, $.preproc_expression)), optional($.operands)),
        ),
        // `MKGLOBAL(name,function,)`
        field("instruction", alias($._macro_call, $.call_syntax_expression)),
        // What a disassembler prints for bytes it cannot decode.
        field("instruction", alias(choice("(bad)", "<unknown>"), $.word)),
        // A mnemonic a macro receives or names, as in `%1 ax, bx` and `%%move rax`. Ranked below, so that
        // `xor %1, %1` stays an `xor`. ~keep
        prec.dynamic(-2, seq(field("instruction", $.preproc_expression), optional(field("operands", $.operands)))),
      ),
    _pasted_mnemonic: ($) => seq($.word, "%+", choice($.word, $.preproc_expression)),
    _pseudo_instruction: ($) =>
      choice(
        $.pseudo_instruction_dx,
        $.pseudo_instruction_resx,
        $.pseudo_instruction_incbin_command,
        $.pseudo_instruction_equ_command,
        $.pseudo_instruction_times_prefix,
        $.pseudo_instruction_alignx_macro,
      ),

    //  #region pseudo instruction
    pseudo_instruction_dx: ($) =>
      seq(choice(...DATA.map(ci)), repeatSep1($.__pseudo_instruction_dx_value, ","), optional(",")),
    pseudo_instruction_resx: ($) =>
      seq(
        choice(...RESERVE.map(ci)),
        $._expression, // critical_expression
      ),
    pseudo_instruction_incbin_command: ($) =>
      seq(
        ci("INCBIN"),
        field("path", $._expression), // constant_charstr
        optional(seq(",", field("offset", $._expression), optional(seq(",", field("length", $._expression))))),
      ),
    pseudo_instruction_equ_command: ($) =>
      seq(
        ci("EQU"), // XXX/FIXME: requires a label before it
        $._expression,
      ),
    pseudo_instruction_times_prefix: ($) =>
      seq(
        ci("TIMES"),
        field("count", $._expression), // critical_expression
        $.instruction,
      ),
    pseudo_instruction_alignx_macro: ($) =>
      seq(
        choice(...["ALIGN", "ALIGNB"].map(ci)),
        $._expression, // critical_expression
        optional(seq(",", $.instruction)),
      ),

    __pseudo_instruction_dx_type: ($) => $.size_hint,
    __pseudo_instruction_dx_atom: ($) => choice($._expression, "?"),
    __pseudo_instruction_dx_parlist: ($) => seq("(", repeatSep1($.__pseudo_instruction_dx_value, ","), ")"),
    __pseudo_instruction_dx_duplist: ($) =>
      seq(
        $._expression,
        ci("DUP"),
        optional($.__pseudo_instruction_dx_type),
        optional("%"),
        $.__pseudo_instruction_dx_parlist,
      ),
    __pseudo_instruction_dx_list: ($) =>
      choice(
        $.__pseudo_instruction_dx_duplist,
        seq("%", $.__pseudo_instruction_dx_parlist),
        seq($.__pseudo_instruction_dx_type, optional("%"), $.__pseudo_instruction_dx_parlist),
      ),
    __pseudo_instruction_dx_value: ($) =>
      choice(
        $.__pseudo_instruction_dx_atom,
        seq($.__pseudo_instruction_dx_type, $.__pseudo_instruction_dx_value),
        $.__pseudo_instruction_dx_list,
      ),
    //  #endregion pseudo instruction
    // #endregion instruction

    // #region operand
    operands: ($) =>
      choice(
        seq(ci("TO"), $.operand), // weird NASM syntax for float instructions
        // A macro argument may be empty, as in `m a,,b`.
        seq($.operand, repeat(seq(",", optional($.operand)))),
        repeat1(seq(",", optional($.operand))),
      ),
    operand: ($) =>
      seq(
        optional($.operand_prefix),
        choice(
          $.register,
          $.segment_offset,
          $.effective_address,
          $._expression,
          $.code_reference,
          // A size a macro names, as in `XMM_DWORD [esi]` and `pixel [src]`. ~keep
          seq(alias($._size_macro, $.size_hint), $.effective_address),
          // Words of the assembler handed to a macro, as in `m dq 1`, `m short` and `m times 4 db 0`. ~keep
          // Ranked last, so that `msg db 1` stays a label and its data. ~keep
          alias(choice(...DATA.map(ci)), $.word),
          // a name spelled like a reserving directive, as in `add resq, 8`
          prec.dynamic(-3, alias(choice(...RESERVE.map(ci)), $.word)),
          prec.dynamic(-3, alias($._data_argument, $.pseudo_instruction_dx)),
          prec.dynamic(-3, alias($._times_argument, $.pseudo_instruction_times_prefix)),
          $.size_hint,
          alias(choice(...["SHORT", "NEAR", "FAR"].map(ci)), $.word),
          // Names that start with a digit, as in `4x4` and `799_m4017`. ~keep
          alias($._digit_name, $.word),
        ),
        repeat($.operand_decorator),
      ),

    _flags_decorator: (_) => token(prec(1, /\{[dD][fF][vV]=[^}\n]*\}/)),

    _data_argument: ($) => seq(choice(...DATA.map(ci)), $._expression),
    // `times 4 db 1` handed to a macro. It takes one value: a comma after it separates the macro's arguments. ~keep
    _times_argument: ($) =>
      seq(ci("TIMES"), field("count", $._expression), alias(choice(...DATA.map(ci)), $.word), $.operand),

    // AVX-512 masking, zeroing, broadcast and rounding, as in `zmm1{k1}{z}`. ~keep
    operand_decorator: (_) =>
      /\{([kK][0-7]|[zZ]|[nN][fF]|[zZ][uU]|1[tT][oO](2|4|8|16|32)|([rR][nNdDuUzZ]-)?[sS][aA][eE]|[dD][fF][vV]=[^}\n]*|[A-Za-z_%][^}\n,]*)\}/,

    _instruction_decorator: (_) => token.immediate(/\{([nN][fF]|[zZ][uU]|[dD][fF][vV]=[^}\n]*)\}/),

    operand_prefix: ($) =>
      choice(
        seq(
          optional(ci("STRICT")),
          choice(
            // `PTR` is how disassemblers and MASM write a size. ~keep
            seq($.size_hint, optional(alias($._ptr, "PTR")), optional(choice(ci("NEAR"), ci("FAR"), ci("SHORT")))),
            ci("SHORT"),
            // `jmp far dword [bx]`
            seq(choice(ci("NEAR"), ci("FAR")), optional($.size_hint)),
          ),
        ),
        ci("STRICT"),
      ),

    size_hint: ($) => choice(...[...SIZES, "MMWORD", "XMMWORD", "YMMWORD", "ZMMWORD", "FWORD", "TBYTE"].map(ci)),

    register: ($) =>
      choice(
        ...[
          "AL",
          "AH",
          "CL",
          "CH",
          "DL",
          "DH",
          "BL",
          "BH",
          "SPL",
          "BPL",
          "SIL",
          "DIL",
          ...withRange("R", 8, 16, "B"),
          "AX",
          "CX",
          "DX",
          "BX",
          "SP",
          "BP",
          "SI",
          "DI",
          ...withRange("R", 8, 16, "W"),
          "EAX",
          "ECX",
          "EDX",
          "EBX",
          "ESP",
          "EBP",
          "ESI",
          "EDI",
          ...withRange("R", 8, 16, "D"),
          "RAX",
          "RCX",
          "RDX",
          "RBX",
          "RSP",
          "RBP",
          "RSI",
          "RDI",
          ...withRange("R", 8, 16),
          // segment registers
          "CS",
          "DS",
          "SS",
          "ES",
          "FS",
          "GS",
          // floating-point registers
          ...withRange("ST", 0, 8),
          "ST(\\([0-7]\\))",
          // instruction pointer, opmask and bound registers
          "RIP",
          "EIP",
          ...withRange("K", 0, 8),
          ...withRange("BND", 0, 4),
          // 64-bit MMX registers
          ...withRange("MM", 0, 8),
          // control registers
          ...withRange("CR", 0, 8),
          // debug registers
          ...withRange("DR", 0, 8),
          // test registers
          ...withRange("TR", 0, 8),
          // alternate register names
          ...withRange("R", 0, 8),
          ...withRange("R", 8, 16, "L"),
          ...withRange("R", 0, 4, "H"),
          ...withRange("R", 0, 4, "L"),
          // SIMD registers
          ...withRange("XMM", 0, 32),
          ...withRange("YMM", 0, 32),
          ...withRange("ZMM", 0, 32),
        ].map(ci),
      ),

    effective_address: ($) =>
      seq(
        "[",
        // YYY: somehow, both optionals could even be moved to expression
        //      this (e.g./maybe) would enable weird macro to be still parsed
        field("hint", repeat(choice(...[...SIZES, "NOSPLIT", "REL", "ABS", "A16", "A32", "A64"].map(ci)))),
        field("segment", optional(seq(choice(...["CS", "DS", "SS", "ES", "FS", "GS"].map(ci)), ":"))),
        choice(
          seq(
            $._expression,
            // A macro that completes an address, as in `[table GLOBAL]`. ~keep
            optional(alias($.word, $.address_suffix)),
            // YYY: could do with better mib expression handling
            optional(seq(",", $._expression)),
          ),
          // an MIB operand without a base, `[,rcx*1]`
          seq(",", $._expression),
        ),
        "]",
      ),

    segment_offset: ($) =>
      seq(
        // YYY: Specific to jump instructions in 16 bit mode, could be revised
        //      to only be valid for jump instructions. Also this is a little hacky
        //      to avoid conflicts
        field(
          "segment",
          seq(
            choice(
              $.binary_expression,
              $.word,
              $.register,
              $.number_literal,
              $.preproc_expression,
              $.parenthesized_expression,
            ),
            ":",
          ),
        ),
        // `ds:[rsi]` and `1:word there`
        choice($._expression, $.effective_address, seq($.size_hint, $._expression)),
      ),

    //  #region constant
    _constant: ($) => choice($.number_literal, $.string_literal, $.float_literal, $.packed_bcd_literal),

    number_literal: ($) => {
      /**
       * the same characters can be used in prefix or suffix notation:
       *  - 0xFF
       *  - FFx
       *  - eax   that's a register!
       *
       * '_'s can be used almost anywhere:
       *  - 0x_FF
       *  - FF_x
       *  - _FFx  is not a number but a word!
       *  - $FF   also a word!
       *  - $_FF  same!
       *
       * when dubious, precedence is probably along:
       *  register > word > constant_numeric
       */
      function _make_num(fixes, digits) {
        return [
          RegExp(`0[${fixes}][${digits}_]*`), // yes, '*' and not '+'
          RegExp(`[${digits}][${digits}_]*[${fixes}]`),
        ];
      }
      return choice(
        // no prefix decimal
        /[0-9][0-9_]*/,
        // $-prefix hexadecimal
        /\$[0-9][0-9A-Fa-f_]*/,
        ..._make_num("HXhx", "0123456789ABCDEFabcdef"),
        ..._make_num("DTdt", "0123456789"),
        ..._make_num("OQoq", "01234567"),
        ..._make_num("BYby", "01"),
      );
    },
    string_literal: ($) =>
      choice(
        /'(\\\r?\n|[^'\n])*'/,
        /"(\\\r?\n|[^"\n])*"/,
        /`(\\\r?\n|\\.|[^\\`\n])*`/,
        // YYY: it never complains about erroneous escapes..:
        //      << All other escape sequences are reserved. >>
        //      .. otherwise below may be more accurate
        /*seq(
        '`',
        repeat(choice(
          seq('\\', choice(
            /['"`\\?abtnvfre0]/,
            /\d{1,3}/, // octal up to 3
            /x[0-9A-Fa-f]{,2}/, // hexadecimal up to 2
            /u[0-9A-Fa-f]{4}/, // hexadecimal unicode 4
            /U[0-9A-Fa-f]{8}/, // hexadecimal unicode 8
          )),
          /[^`\\]/,
        )),
        '`',
      ),*/
      ),
    float_literal: ($) => {
      /**
       * has common points with parsing constant_numeric,
       * becomes a floating point when has dot or exponent
       * (and no suffix notation for obvious reasons)
       *
       * XXX/FIXME/CLEANME or something
       *
       * this is probably not always accurate with eg.:
       *  - 0xB1AB1Ae-0BA ; should be invalid
       *  - 0d1.5e ; should be valid
       *
       * this first one can actually introduce quite the erroneous
       * parsing (constant_floatpt instead of a binary_expression)
       */
      function _make_flt(fixes, digits, expo, expd) {
        const frac = `[${digits}_]*`;
        const expn = `[${expo}][-+]?[${expd}]+`;
        return [
          RegExp(`0[${fixes}][${digits}_]*\\.${frac}(${expn})?`), // try with a period
          RegExp(`0[${fixes}][${digits}_]*(${expn})`), // no period, try with an exponent
        ];
      }
      const O9 = "0123456789";
      const OF = O9 + "ABCDEFabcdef";
      return choice(
        // no prefix decimal (with and without period)
        RegExp(`[${O9}][${O9}_]*\\.[${O9}_]*([Ee][-+]?[${O9}_]+)?`),
        RegExp(`[${O9}][${O9}_]*[Ee][-+]?[${O9}_]+`),
        // $-prefix hexadecimal (with and without period)
        RegExp(`\\$[${O9}][${OF}_]*\\.[${OF}_]*([Ee][-+]?[${OF}_]+|[Pp][-+]?[${O9}_]+)?`),
        RegExp(`\\$[${O9}][${OF}_]*([Ee][-+]?[${OF}_]+|[Pp][-+]?[${O9}_]+)`),
        ..._make_flt("HXhx", OF, "Ee", OF),
        ..._make_flt("HXhx", OF, "Pp", O9),
        ..._make_flt("DTdt", O9, "Ee", O9),
        ..._make_flt("OQoq", "01234567", "Pp", O9),
        ..._make_flt("BYby", "01", "Pp", O9),
      );
    },
    packed_bcd_literal: ($) => {
      // not covered: << can include up to 18 decimal digits >>
      return choice(
        /0[Pp][0-9_]*/, // yes, '*' and not '+'
        /[0-9][0-9_]*[Pp]/,
      );
    },
    //  #endregion constant

    //  #region expression
    _expression: ($) =>
      choice(
        $.conditional_expression,
        $.binary_expression,
        $.unary_expression,
        $.call_syntax_expression,
        $.parenthesized_expression,
        $.grouped_expression,
        $.preproc_expression,
        $.register,
        $.word,
        $._constant,
        alias("$", $.line_here_token),
        alias("$$", $.section_here_token),
      ),

    conditional_expression: ($) =>
      prec.right(
        1,
        seq(
          field("condition", $._expression),
          "?",
          field("consequence", $._expression),
          ":",
          field("alternative", $._expression),
        ),
      ),
    binary_expression: ($) => {
      const ops = [
        [ci("WRT")],
        ["||"],
        ["^^"],
        ["&&"],
        ["=", "==", "!=", "<>", "<", "<=", ">", ">=", "<=>"],
        ["|"],
        ["^"],
        ["&"],
        ["<<", ">>", "<<<", ">>>"],
        ["+", "-"],
        ["*", "/", "//", "%", "%%"],
        ["%+", "%,"], // preprocessor (hence higher precedence)
      ];
      // no `flatMap`, use `reduce`
      return prec(
        2,
        choice(
          ...ops.reduce(
            (acc, ls, k) =>
              acc.concat(
                ls.map((op) =>
                  prec.left(k, seq(field("left", $._expression), field("operator", op), field("right", $._expression))),
                ),
              ),
            [],
          ),
        ),
      ); // [] is reduce's `initialValue`
    },
    unary_expression: ($) => {
      // `__utf16__ "text"`, also spelled `__?utf16le?__`
      const encoding = /__\??[uU][tT][fF](16|32)([lLbB][eE])?\??__[ \t]/;
      const operator = choice("-", "+", "~", "!", ci("SEG"), encoding);
      return prec.left(3, seq(field("operator", operator), field("argument", $._expression)));
    },
    call_syntax_arguments: ($) => seq("(", optional($._expression), repeat(seq(",", optional($._expression))), ")"),
    call_syntax_expression: ($) =>
      prec.right(
        4,
        seq(
          field("base", $.word),
          field("arguments", $.call_syntax_arguments),
          // `mangle(name).avx2`
          optional(field("suffix", alias(token.immediate(/\.[A-Za-z0-9_$#@~.?]+/), $.word))),
        ),
      ),
    // A call that starts a line has its `(` against the name. ~keep
    _macro_call: ($) =>
      seq(field("base", $.word), field("arguments", alias($._macro_call_arguments, $.call_syntax_arguments))),
    _macro_call_arguments: ($) =>
      seq(token.immediate("("), optional($.operand), repeat(seq(",", optional($.operand))), ")"),
    parenthesized_expression: ($) => seq("(", $._expression, ")"),
    // Braces make one macro argument of a list or of an instruction. ~keep
    grouped_expression: ($) => seq("{", $._brace_item, repeat(seq(",", optional($._brace_item))), "}"),
    _brace_item: ($) =>
      choice(
        $.operand,
        prec.dynamic(
          -1,
          seq(
            repeat($.instruction_prefix),
            choice(alias($.word, $.actual_instruction), $.preproc_expression),
            $.operand,
          ),
        ),
      ),
    // A name pasted onto a macro parameter, as in `%1_loop`. ~keep
    _pasted_parameter: (_) => /%[0-9]+([A-Za-z_$#@~.?]|%[0-9]+)([A-Za-z0-9_$#@~.?]|%[0-9]+)*/,

    preproc_expression: ($) =>
      choice(
        $._pasted_parameter,
        // environement variables
        /%!([A-Z_a-z][0-9A-Z_a-z]+|'[^']*'|"[^"]*")/,
        // "macro indirection"
        seq("%[", $._expression, "]"),
        // macro local and context local
        /%(\$|\$\$|%)[A-Za-z._?]([A-Za-z0-9_$#@~.?]|%[0-9]+|%\$+[A-Za-z_.?])*/,
        /%%[0-9]+/,
        // preprocessor functions such as `%str(x)` and `%map(f, a, b)`; their arguments are text ~keep
        seq(
          /%([aA][bB][sS]|[cC][hH][rR]|[cC][oO][nN][dD]|[cC][oO][uU][nN][tT]|[eE][vV][aA][lL]|[fF][iI][nN][dD][iI]?|[hH][eE][xX]|[iI][sS][A-Za-z]+|[mM][aA][pP]|[nN][uU][mM]|[oO][rR][dD]|[sS][eE][lL]|[sS][tT][rR]([cC][aA][tT]|[lL][eE][nN])?|[sS][uU][bB][sS][tT][rR]|[tT][oO][kK]|[bB]2[hH][sS]|[hH][sS]2[bB]|[dD][eE][pP][eE][nN][dD]|[lL][iI][mM][iI][tT]|[pP][aA][tT][hH][sS][eE][aA][rR][cC][hH]|[rR][eE][aA][lL][pP][aA][tT][hH])\(/,
          optional(alias(token.immediate(/([^()\n]|\(([^()\n]|\([^()\n]*\))*\))+/), $.preproc_arg)),
          ")",
        ),
        // macro context tokens
        choice("%?", "%??", "%*?", "%*??", "%0", "%00"),
        // macro parameters
        /%[-+]?[0-9]+/,
        // other expansion
        seq(
          "%{",
          $._expression,
          optional(seq(":", $._expression)),
          "}",
          optional(token.immediate(/[A-Za-z0-9_$#@~.?]+/)),
        ),
      ),
    //  #endregion expression
    // #endregion operand
    //#endregion source_line

    // `#` starts a comment only in disassembler output; NASM has no token that starts with it. ~keep
    comment: ($) => token(choice(/;(\\\r?\n|.)*/, /#[^\r\n]*/)),
    // note: `@bidoof` sould not be valid as per the doc (same with `$@bidoof`)
    // A macro parameter may be pasted into a name, as in `_%1_done`. ~keep
    word: ($) =>
      prec(-5, /(\$*[A-Za-z._?]|\$@)([A-Za-z0-9_$#@~.?]|%[-+]?[0-9]+|%\$+[A-Za-z_.?]|%\[([^\[\]\n]|\[[^\]\n]*\])*\])*/),

    // Kept last: a suffixed number such as `10h` is the same length, and the earlier rule wins. ~keep
    _digit_name: (_) => /[1-9][0-9]*[A-Za-z_][A-Za-z0-9_]*/,
  },
});

/** to circumvent 'rule maches empty string' while not duplicating code */
function _source_lines($, ...more) {
  return repeatSep(
    optional(
      choice(
        ...more,
        $.struc_declaration,
        $.struc_instance,
        $.source_line,
        $._preproc_directive,
        $._assembl_directive,
        $._listing,
      ),
    ),
    /\r?\n/,
  );
}

// `%ifidn a, b` and its relatives compare two or more token lists. ~keep
function _condition($) {
  const condition = field(
    "condition",
    choice($._expression, alias($._digit_name, $.word), alias($._sized_condition, $.operand)),
  );
  // also token lists side by side, as in `%ifdef A B` and `%ifmacro name 1`
  const next = choice(seq(",", condition), field("condition", choice($.word, $.number_literal)));
  return seq(condition, repeat(next));
}

function repeatSep1(rule, sep) {
  return seq(rule, repeat(seq(sep, rule)));
}

function repeatSep(rule, sep) {
  return optional(repeatSep1(rule, sep));
}

function withRange(prefix, min, max, suffix) {
  return Array.from(Array(max - min).keys()).map((n) => prefix + (n + min) + (suffix || ""));
}

/**
 * @param {string} word
 * @see https://github.com/tree-sitter/tree-sitter/issues/261
 */
function ci(word) {
  const pat = word
    .split("")
    .map((c) => (c.toUpperCase() === c.toLowerCase() ? c : `[${c.toLowerCase()}${c.toUpperCase()}]`))
    .join("");
  return RegExp(pat);
}
