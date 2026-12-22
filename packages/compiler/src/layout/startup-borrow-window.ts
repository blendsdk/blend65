/** First BASIC-owned zero-page byte that startup must preserve; $02 is free. */
export const C64_BASIC_BORROW_START = 0x03;

/** Last BASIC-owned zero-page byte admitted by the cooperative startup contract. */
export const C64_BASIC_BORROW_END = 0x8f;

/** Maximum contiguous snapshot length, derived from the complete borrowed window. */
export const C64_STARTUP_MAX_BORROWED_BYTES = C64_BASIC_BORROW_END - C64_BASIC_BORROW_START + 1;

/** The largest safe DEX/BPL seed is $80; including index zero adds one byte to the count. */
export const C64_STARTUP_BPL_MAX_BYTES = 0x80 + 1;
