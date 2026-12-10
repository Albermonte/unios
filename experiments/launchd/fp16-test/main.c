#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

struct vector_bits {
    uint64_t low, high;
};

typedef uint64_t compare_fn(const uint16_t *, const uint16_t *, uint64_t);

extern uint64_t fp16_backboardd(struct vector_bits *, const uint16_t *);
extern uint64_t fp16_conditional(const uint16_t *, const uint16_t *, uint64_t);
extern void fp16_negate(struct vector_bits *, const struct vector_bits *);
extern uint64_t fp16_equal_mask(struct vector_bits *, const struct vector_bits *, const struct vector_bits *);
extern uint64_t fp16_integer(uint64_t *, const uint16_t *, const uint16_t *);
extern void fp16_color(struct vector_bits *, const uint64_t *);
extern void fp16_equal_zero(struct vector_bits *, const uint64_t *);
extern void fp16_minmax_root(struct vector_bits *, const uint64_t *, const uint64_t *);
extern void fp16_render_math(struct vector_bits *, const uint64_t *, const uint64_t *);
extern uint64_t fp16_masks(struct vector_bits *, const struct vector_bits *, const struct vector_bits *);
extern void fp16_select(struct vector_bits *, const struct vector_bits *, const struct vector_bits *, int64_t);
extern void fp16_register_moves(struct vector_bits *, uint64_t, uint64_t);
extern void fp16_other_immediates(struct vector_bits *);
extern compare_fn fp16_fcmp, fp16_fcmpe, fp16_fcmp_zero, fp16_fcmpe_zero;

enum { less = 8, equal = 6, greater = 2, unordered = 3 };
enum { ioc = 1, dzc = 2 };

struct comparison {
    const char *name;
    uint16_t lhs, rhs;
    unsigned nzcv, fcmp_fpsr, fcmpe_fpsr;
};

static const struct comparison register_cases[] = {
    { "less",          0x3800, 0x3c00, less,      0,   0 },
    { "equal",         0x3c00, 0x3c00, equal,     0,   0 },
    { "greater",       0x4000, 0x3c00, greater,   0,   0 },
    { "+zero,-zero",   0x0000, 0x8000, equal,     0,   0 },
    { "-zero,+zero",   0x8000, 0x0000, equal,     0,   0 },
    { "negative",      0xc000, 0xbc00, less,      0,   0 },
    { "infinity",      0x7c00, 0x7bff, greater,   0,   0 },
    { "subnormal",     0x0001, 0x0000, greater,   0,   0 },
    { "qNaN lhs",      0x7e01, 0x3c00, unordered, 0,   ioc },
    { "qNaN rhs",      0x3c00, 0xfe01, unordered, 0,   ioc },
    { "sNaN lhs",      0x7c01, 0x3c00, unordered, ioc, ioc },
    { "sNaN rhs",      0x3c00, 0xfc01, unordered, ioc, ioc },
    { "qNaN,sNaN",     0x7e01, 0xfc01, unordered, ioc, ioc },
};

static const struct comparison zero_cases[] = {
    { "less",          0xbc00, 0, less,      0,   0 },
    { "+zero",         0x0000, 0, equal,     0,   0 },
    { "-zero",         0x8000, 0, equal,     0,   0 },
    { "greater",       0x3c00, 0, greater,   0,   0 },
    { "qNaN",          0x7e01, 0, unordered, 0,   ioc },
    { "sNaN",          0x7c01, 0, unordered, ioc, ioc },
};

static unsigned checks, failures;

static void check_flags(const char *op, const char *name, uint64_t result,
                        unsigned expected_nzcv, unsigned expected_fpsr)
{
    unsigned nzcv = (result >> 28) & 15;
    unsigned fpsr = result >> 32;
    int passed = nzcv == expected_nzcv && fpsr == expected_fpsr;

    printf("%s %s NZCV=%x FPSR=%08x %s\n", op, name, nzcv, fpsr,
           passed ? "PASS" : "FAIL");
    if (!passed) {
        printf("  expected NZCV=%x FPSR=%08x\n", expected_nzcv, expected_fpsr);
    }
    ++checks;
    failures += !passed;
}

static void check_move(const char *name, struct vector_bits result, unsigned half)
{
    int passed = result.low == half && result.high == 0;
    printf("FMOV %s V=%016" PRIx64 "%016" PRIx64 " %s\n", name, result.high,
           result.low, passed ? "PASS" : "FAIL");
    if (!passed) {
        printf("  expected V=%032x\n", half);
    }
    ++checks;
    failures += !passed;
}

int main(void)
{
    uint64_t saved_fpcr;
    __asm__ volatile("mrs %0, fpcr" : "=r"(saved_fpcr));
    __asm__ volatile("msr fpcr, xzr");
    setvbuf(stdout, NULL, _IOLBF, 0);

    struct vector_bits result;
    for (size_t i = 0; i < sizeof register_cases / sizeof *register_cases; ++i) {
        const struct comparison *test = &register_cases[i];
        if (test->rhs == 0x3c00) {
            uint64_t flags = fp16_backboardd(&result, &test->lhs);
            check_move("h1,#1.0", result, 0x3c00);
            check_flags("backboardd pair", test->name, flags, test->nzcv, test->fcmp_fpsr);
        }
        check_flags("FCMP", test->name, fp16_fcmp(&test->lhs, &test->rhs, 0),
                    test->nzcv, test->fcmp_fpsr);
        check_flags("FCMPE", test->name, fp16_fcmpe(&test->lhs, &test->rhs, 0),
                    test->nzcv, test->fcmpe_fpsr);
    }
    for (size_t i = 0; i < sizeof zero_cases / sizeof *zero_cases; ++i) {
        const struct comparison *test = &zero_cases[i];
        check_flags("FCMP #0.0", test->name, fp16_fcmp_zero(&test->lhs, &test->rhs, 0),
                    test->nzcv, test->fcmp_fpsr);
        check_flags("FCMPE #0.0", test->name, fp16_fcmpe_zero(&test->lhs, &test->rhs, 0),
                    test->nzcv, test->fcmpe_fpsr);
    }

    uint16_t one = 0x3c00, qnan = 0x7e01, snan = 0x7c01;
    check_flags("FCMP", "sNaN with DZC set", fp16_fcmp(&one, &snan, dzc),
                unordered, dzc | ioc);
    check_flags("FCMP", "ordered with IOC set", fp16_fcmp(&one, &one, ioc), equal, ioc);
    check_flags("FCMPE", "qNaN with DZC set", fp16_fcmpe(&one, &qnan, dzc),
                unordered, dzc | ioc);

    struct vector_bits other[3];
    fp16_other_immediates(other);
    check_move("h31,#-1.5", other[0], 0xbe00);
    check_move("h16,#0.125", other[1], 0x3000);
    check_move("h0,#31.0", other[2], 0x4fc0);

    struct vector_bits moves[3];
    fp16_register_moves(moves, UINT64_C(0xdeadbeef89abceef), UINT64_C(0xffffffff7654abcd));
    check_move("H <- W", moves[0], 0xceef);
    check_move("X <- H", (struct vector_bits){ moves[1].low, 0 }, 0xceef);
    check_move("H <- X -> W", (struct vector_bits){ moves[1].high, 0 }, 0xabcd);
    check_move("H <- WZR", moves[2], 0);

    check_flags("FCCMPE", "condition true", fp16_conditional(&one, &one, 0), equal, 0);
    check_flags("FCCMPE", "condition false ignores sNaN", fp16_conditional(&one, &snan, 1), 9, 0);
    check_flags("FCCMPE", "condition true and qNaN", fp16_conditional(&one, &qnan, 0), unordered, ioc);

    const struct vector_bits source = { UINT64_C(0x7c01fe01bc008000), UINT64_C(0x00013c000000fc00) };
    const uint64_t signs = UINT64_C(0x8000800080008000);
    struct vector_bits negated[2];
    fp16_negate(negated, &source);
    int neg_ok = negated[0].low == (source.low ^ signs) && negated[0].high == 0 &&
                 negated[1].low == (source.low ^ signs) && negated[1].high == (source.high ^ signs);
    ++checks;
    failures += !neg_ok;
    printf("FNEG 4H/8H sign and payload %s\n", neg_ok ? "PASS" : "FAIL");

    const struct vector_bits mask_lhs = { UINT64_C(0xfe013c0080004000), UINT64_C(0x0000fc00bc007c01) };
    const struct vector_bits mask_rhs = { UINT64_C(0x00003c0000003c00), UINT64_MAX };
    struct vector_bits masks[2];
    uint64_t mask_fpsr = fp16_masks(masks, &mask_lhs, &mask_rhs);
    int masks_ok = masks[0].low == UINT64_C(0xffff) && masks[0].high == 0 &&
                   masks[1].low == 0 && masks[1].high == UINT64_C(0x0000ffffffff0000) && mask_fpsr == ioc;
    ++checks;
    failures += !masks_ok;
    printf("FCMGT/FCMLT lane masks and FPSR %s\n", masks_ok ? "PASS" : "FAIL");
    fp16_select(&result, &mask_lhs, &mask_rhs, -1);
    check_move("FCSEL MI true", result, 0x3c00);
    fp16_select(&result, &mask_lhs, &mask_rhs, 1);
    check_move("FCSEL MI false", result, 0x4000);

    uint64_t equal_fpsr = fp16_equal_mask(&result, &mask_lhs, &mask_rhs);
    int equal_ok = result.low == UINT64_C(0x0000ffffffff0000) && result.high == 0 && equal_fpsr == 0;
    ++checks;
    failures += !equal_ok;
    printf("FCMEQ signed zeros, equal values and quiet NaN %s\n", equal_ok ? "PASS" : "FAIL");
    const uint64_t math_a = UINT64_C(0x4000400040004000), math_b = UINT64_C(0x4200420042004200);
    struct vector_bits math[4];
    fp16_render_math(math, &math_a, &math_b);
    check_move("FADD 2+3", math[0], 0x4500);
    check_move("FADDP 2+2", math[1], 0x4400);
    int math_ok = math[2].low == UINT64_C(0x4600460046004600) && math[2].high == 0 &&
                  math[3].low == UINT64_C(0x4d004d004d004d00) && math[3].high == 0;
    ++checks;
    failures += !math_ok;
    printf("FMUL and FMLA packed half %s\n", math_ok ? "PASS" : "FAIL");

    const uint64_t zero_lanes = UINT64_C(0x0001800000007e01);
    fp16_equal_zero(&result, &zero_lanes);
    int zero_ok = result.low == UINT64_C(0x0000ffffffff0000) && result.high == 0;
    ++checks;
    failures += !zero_ok;
    printf("FCMEQ zero immediate, signed zero, subnormal and qNaN %s\n", zero_ok ? "PASS" : "FAIL");
    const uint64_t integers = UINT64_C(0x0003000200010000);
    fp16_color(math, &integers);
    int color_ok = math[0].low == UINT64_C(0x420040003c000000) && math[0].high == 0 &&
                   math[1].low == UINT64_C(0xffffffffffff0000) && math[1].high == 0 &&
                   math[2].low == UINT64_C(0xc600c00000000000) && math[2].high == 0;
    ++checks;
    failures += !color_ok;
    printf("UCVTF, FCMGT zero and FMLS color blend %s\n", color_ok ? "PASS" : "FAIL");
    uint64_t converted[2];
    const uint16_t minus_three = 0xc200, two = 0x4000, infinity = 0x7c00;
    uint64_t converted_flags = fp16_integer(converted, &minus_three, &two);
    int int_ok = converted_flags == 16 && converted[0] == UINT32_MAX && converted[1] == UINT64_MAX;
    converted_flags = fp16_integer(converted, &infinity, &two);
    int_ok = int_ok && converted_flags == ioc && converted[0] == INT32_MAX && converted[1] == INT64_MAX;
    ++checks;
    failures += !int_ok;
    printf("FDIV and FCVTZS truncate, saturate and update FPSR %s\n", int_ok ? "PASS" : "FAIL");
    const uint64_t four = UINT64_C(0x4400440044004400);
    fp16_minmax_root(math, &four, &math_a);
    check_move("FMINNM min(4,2)", math[0], 0x4000);
    int root_ok = math[1].low == four && math[1].high == 0 &&
                  math[2].low == UINT64_C(0x37fc37fc37fc37fc) && math[2].high == 0 &&
                  math[3].low == UINT64_C(0xc100c100c100c100) && math[3].high == 0;
    ++checks;
    failures += !root_ok;
    printf("FMAXNM, FRSQRTE and FRSQRTS %s\n", root_ok ? "PASS" : "FAIL");
    __asm__ volatile("msr fpcr, %0" : : "r"(saved_fpcr));
    printf("fp16-test: %u/%u checks passed\n", checks - failures, checks);
    return failures != 0;
}
