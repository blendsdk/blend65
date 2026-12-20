/**
 * Instructions that leave the straight line on their own, outside any
 * structured block terminator: a raw jump, a return through the stack, and the
 * interrupt transfers. Code after one of them in a block is not where control
 * goes next, so a walk that follows instructions in order must stop at them.
 *
 * A plain `jsr` is not listed: it comes back to the next instruction, and each
 * walk decides for itself what a call means to it.
 *
 * @example
 * if (block.instructions.some(({ opcode }) => RAW_TRANSFERS.has(opcode))) return undefined;
 */
export const RAW_TRANSFERS: ReadonlySet<string> = new Set(["jmp", "rts", "rti", "brk"]);
