// Tokens that depend on what follows them. The scanner keeps no state.

#include "tree_sitter/parser.h"

#include <stdbool.h>
#include <string.h>

enum TokenType {
    LISTING_ADDRESS,
    MACHINE_CODE,
    CODE_ADDRESS,
    SIZE_MACRO,
    PTR,
    SENTINEL,
};

static bool is_hex(int32_t c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'); }

static bool is_blank(int32_t c) { return c == ' ' || c == '\t'; }

static bool is_end(TSLexer *lexer) { return lexer->eof(lexer) || lexer->lookahead == '\r' || lexer->lookahead == '\n'; }

static void advance(TSLexer *lexer) { lexer->advance(lexer, false); }

// Consumes one byte of machine code, two hexadecimal digits standing alone.
static bool scan_byte(TSLexer *lexer) {
    for (int i = 0; i < 2; i++) {
        if (!is_hex(lexer->lookahead)) {
            return false;
        }
        advance(lexer);
    }
    return is_blank(lexer->lookahead) || is_end(lexer);
}

// The bytes column: bytes one blank apart. A wider gap starts the instruction.
static bool scan_machine_code(TSLexer *lexer) {
    if (!scan_byte(lexer)) {
        return false;
    }
    lexer->mark_end(lexer);
    while (lexer->lookahead == ' ') {
        advance(lexer);
        if (!scan_byte(lexer)) {
            break;
        }
        lexer->mark_end(lexer);
    }
    return true;
}

// Consumes a byte and tells whether it is spelled like the `db` or `dd` of a NASM data line.
static bool scan_data_byte(TSLexer *lexer, bool *data_word) {
    int32_t first = lexer->lookahead | 0x20;
    if (!is_hex(lexer->lookahead)) {
        return false;
    }
    advance(lexer);
    int32_t second = lexer->lookahead | 0x20;
    if (!is_hex(lexer->lookahead)) {
        return false;
    }
    advance(lexer);
    *data_word = first == 'd' && (second == 'b' || second == 'd');
    return is_blank(lexer->lookahead) || is_end(lexer);
}

// Whether a column that starts with `db` or `dd` is bytes and not data: the pairs are one space apart, and a tab leads
// to an instruction or, on a continuation line, the line ends after at least three of them.
static bool data_column_follows(TSLexer *lexer) {
    int count = 1;
    while (lexer->lookahead == ' ') {
        advance(lexer);
        if (!scan_byte(lexer)) {
            break;
        }
        count++;
    }
    if (count < 2) {
        return false;
    }
    bool tab = false;
    while (is_blank(lexer->lookahead)) {
        tab = tab || lexer->lookahead == '\t';
        advance(lexer);
    }
    if (is_end(lexer)) {
        return count > 2;
    }
    return tab && lexer->lookahead != ';';
}

// After an address that starts with a letter, such as `add:`, only a bytes column tells it from a label: that column
// is followed by a tab or by at least two spaces.
static bool bytes_column_follows(TSLexer *lexer) {
    while (is_blank(lexer->lookahead)) {
        advance(lexer);
    }
    bool data_word = false;
    if (!scan_data_byte(lexer, &data_word)) {
        return false;
    }
    if (data_word) {
        return data_column_follows(lexer);
    }
    do {
        if (is_end(lexer) || lexer->lookahead == '\t') {
            return true;
        }
        advance(lexer);
        if (is_blank(lexer->lookahead) || is_end(lexer)) {
            return true;
        }
    } while (scan_byte(lexer));
    return false;
}

// A symbol annotation is looked for this far, which keeps a long line of comparisons linear.
#define MAX_ANNOTATION 4096

// Whether the rest of the line, from a `<`, ends with `>` before any comment. A symbol starts against its `<`.
static bool annotation_follows(TSLexer *lexer) {
    advance(lexer);
    if (is_blank(lexer->lookahead) || lexer->lookahead == '=' || lexer->lookahead == '>') {
        return false;
    }
    int32_t last = 0;
    for (int i = 0; i < MAX_ANNOTATION && !is_end(lexer) && lexer->lookahead != ';' && lexer->lookahead != '#'; i++) {
        if (!is_blank(lexer->lookahead)) {
            last = lexer->lookahead;
        }
        advance(lexer);
    }
    return last == '>' && (is_end(lexer) || lexer->lookahead == ';' || lexer->lookahead == '#');
}

static bool is_name_start(int32_t c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'; }

static bool is_name(int32_t c) { return is_name_start(c) || (c >= '0' && c <= '9'); }

// The assembler's own words that may stand before a `[`; the grammar reads those.
static bool is_keyword(const char *name) {
    static const char *const keywords[] = {"abs",   "byte",    "dword",   "far",     "fword",   "mmword", "near",
                                           "nosplit", "oword", "ptr",     "qword",   "rel",     "short",  "strict",
                                           "tbyte", "to",      "tword",   "word",    "xmmword", "ymmword", "yword",
                                           "zmmword", "zword"};
    for (size_t i = 0; i < sizeof(keywords) / sizeof(keywords[0]); i++) {
        if (strcmp(name, keywords[i]) == 0) {
            return true;
        }
    }
    return false;
}

// Uppercase mnemonics that take a memory operand, so that `start MOV [bx], al` stays a label and its instruction.
static bool is_mnemonic(const char *name) {
    static const char *const mnemonics[] = {
        "adc",    "add",   "and",   "bt",     "btc",    "btr",    "bts",    "call",   "cmp",   "dec",  "div",
        "fild",   "fist",  "fistp", "fld",    "fst",    "fstp",   "idiv",   "imul",   "inc",   "jmp",  "lea",
        "lgdt",   "lidt",  "mov",   "movaps", "movd",   "movdqa", "movdqu", "movq",   "movsx", "movups",
        "movsxd", "movzx", "mul",   "neg",    "not",    "or",     "pop",    "push",   "rcl",   "rcr",  "rol",
        "ror",    "sal",   "sar",   "sbb",    "sgdt",   "shl",    "shr",    "sidt",   "sub",   "test", "xadd",
        "xchg",   "xor"};
    for (size_t i = 0; i < sizeof(mnemonics) / sizeof(mnemonics[0]); i++) {
        if (strcmp(name, mnemonics[i]) == 0) {
            return true;
        }
    }
    return false;
}

// A size a macro names, as in `XMM_DWORD [esi]`: a name before `[` that has a capital, or x264's `pixel`. A lowercase
// name is left alone, so that `label add [ebx], 1` stays a label and its instruction. A name of hexadecimal digits may
// instead be a branch target such as `a0 <main+0x10>`.
static bool scan_name(TSLexer *lexer, const bool *valid_symbols) {
    char lower[8] = {0};
    size_t length = 0;
    bool capital = false;
    bool hex = true;
    while (is_name(lexer->lookahead)) {
        int32_t c = lexer->lookahead;
        capital = capital || (c >= 'A' && c <= 'Z');
        hex = hex && is_hex(c);
        if (length < sizeof(lower) - 1) {
            lower[length] = (char)(c >= 'A' && c <= 'Z' ? c - 'A' + 'a' : c);
        }
        length++;
        advance(lexer);
    }
    lexer->mark_end(lexer);
    while (is_blank(lexer->lookahead)) {
        advance(lexer);
    }
    bool short_name = length < sizeof(lower);
    // `dword ptr [rax]` and `qword ptr fs:0x28`, where `ptr` is not the name of a symbol.
    if (valid_symbols[PTR] && strcmp(lower, "ptr") == 0 && short_name) {
        lexer->result_symbol = PTR;
        if (lexer->lookahead == '[') {
            return true;
        }
        while (is_name(lexer->lookahead)) {
            advance(lexer);
        }
        return lexer->lookahead == ':';
    }
    if (valid_symbols[SIZE_MACRO] && lexer->lookahead == '[') {
        lexer->result_symbol = SIZE_MACRO;
        return !(short_name && (is_keyword(lower) || is_mnemonic(lower))) &&
               (capital || (short_name && strcmp(lower, "pixel") == 0));
    }
    if (valid_symbols[CODE_ADDRESS] && hex && lexer->lookahead == '<') {
        lexer->result_symbol = CODE_ADDRESS;
        return annotation_follows(lexer);
    }
    return false;
}

void *tree_sitter_nasm_external_scanner_create(void) { return NULL; }

void tree_sitter_nasm_external_scanner_destroy(void *payload) {}

unsigned tree_sitter_nasm_external_scanner_serialize(void *payload, char *buffer) { return 0; }

void tree_sitter_nasm_external_scanner_deserialize(void *payload, const char *buffer, unsigned length) {}

bool tree_sitter_nasm_external_scanner_scan(void *payload, TSLexer *lexer, const bool *valid_symbols) {
    if (valid_symbols[SENTINEL]) {
        return false;
    }
    // Newlines separate lines and are left to the parser.
    while (is_blank(lexer->lookahead)) {
        lexer->advance(lexer, true);
    }
    if ((valid_symbols[SIZE_MACRO] || valid_symbols[PTR]) && is_name_start(lexer->lookahead)) {
        return scan_name(lexer, valid_symbols);
    }
    if (!is_hex(lexer->lookahead)) {
        return false;
    }
    if (valid_symbols[MACHINE_CODE]) {
        lexer->result_symbol = MACHINE_CODE;
        return scan_machine_code(lexer);
    }
    if (!valid_symbols[LISTING_ADDRESS] && !valid_symbols[CODE_ADDRESS]) {
        return false;
    }
    bool starts_with_digit = lexer->lookahead <= '9';
    while (is_hex(lexer->lookahead)) {
        advance(lexer);
    }
    // `0x100004383 <symbol>`, as llvm-objdump writes a target.
    if (valid_symbols[CODE_ADDRESS] && lexer->lookahead == 'x') {
        advance(lexer);
        while (is_hex(lexer->lookahead)) {
            advance(lexer);
        }
    }
    lexer->mark_end(lexer);
    if (valid_symbols[LISTING_ADDRESS] && lexer->lookahead == ':') {
        advance(lexer);
        lexer->result_symbol = LISTING_ADDRESS;
        return starts_with_digit || bytes_column_follows(lexer);
    }
    if (!is_blank(lexer->lookahead)) {
        return false;
    }
    while (is_blank(lexer->lookahead)) {
        advance(lexer);
    }
    if (lexer->lookahead != '<') {
        return false;
    }
    // `0000000000001139 <main>:` starts a line; `1030 <puts@plt>` is an operand.
    if (valid_symbols[LISTING_ADDRESS]) {
        lexer->result_symbol = LISTING_ADDRESS;
        return true;
    }
    lexer->result_symbol = CODE_ADDRESS;
    return annotation_follows(lexer);
}
