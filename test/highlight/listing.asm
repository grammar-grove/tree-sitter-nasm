    mov rax, sil ; comment
#       ^ constant.builtin
#            ^ constant.builtin
#                ^ comment
    mov eax, 1
#            ^ constant.numeric.integer
    lock add rax, value
#   ^ keyword
    call 1030 <puts@plt>
#             ^ comment
