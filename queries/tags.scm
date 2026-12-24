; NASM (`.asm`, `.nasm`). Global labels, `equ` constants, structures and single-line and
; multi-line macros. Local labels (`.loop:`) belong to the preceding global label, and the fields
; of a `struc` are local to it; neither is tagged.

; `LEN equ 13`
(source_line
  (label
    name: (word) @name)
  (instruction
    (pseudo_instruction_equ_command))) @definition.constant

; `_start:` and `msg: db "Hello", 10`
(source_line
  (label
    name: (word) @name
    (#not-match? @name "^\\."))) @definition.label

; `struc point ... endstruc`
(struc_declaration
  name: (word) @name) @definition.class

; `%define SYS_EXIT 60` and `%macro exit 1 ... %endmacro`
[(preproc_def name: (word) @name)
 (preproc_multiline_macro name: (word) @name)] @definition.macro

; `call print`
((actual_instruction
  instruction: (word)
  operands: (operands
    .
    (operand
      (word) @name))) @reference.call
  (#match? @reference.call "^[Cc][Aa][Ll][Ll][ \t]"))

; `0000000000001139 <main>:` in `objdump -d` output
(listing_symbol
  name: (symbol_name) @name) @definition.label
