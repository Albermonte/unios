ENTRY(_start)
SECTIONS {
  . = 0x100000400;
  .payload : { *(.text*) *(.rodata*) }
}
