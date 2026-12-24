%define SYS_EXIT 60
;       ^ definition.macro

%macro exit 1
;      ^ definition.macro
    syscall
%endm

LEN equ 13
; <- definition.constant

struc point
;     ^ definition.class
    .x: resd 1
endstruc

section .data
msg: db "Hello", 10
; <- definition.label

_start:
; <- definition.label
    CALL print
;        ^ reference.call
.loop:
    jnz .loop

print:
; <- definition.label
    ret
