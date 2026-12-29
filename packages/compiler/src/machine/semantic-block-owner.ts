/**
 * Label suffixes that lowering and layout append to a source block's label when
 * they split it. Each split stays part of the same source block: a call that
 * cannot return closes off its remainder, a multi-byte step splits at its carry
 * test, a switch splits per byte, a layout bridge belongs to the source edge, and an end that
 * several blocks share belongs to the first of them.
 */
const SPLIT_PREFIXES = [
  ".main.",
  ".irq",
  ".nmi",
  ".interrupt.",
  ".fn.",
  ".wait.",
  ".shift.",
  ".multiply.",
  ".divide.",
  ".boolean.",
  ".unit.",
  ".copy.",
  ".move.",
  ".fill.",
  ".switch.",
  ".indirect.",
  ".call.",
  ".fallthrough.",
  ".tail.",
  ".bounds.",
] as const;

/**
 * Find the source CFG block that owns one machine block, by its label.
 * @param label Machine block label, before or after final layout.
 * @param blocks The owning function's source blocks.
 * @returns The owning source block, or undefined when the label names none.
 * @example const owner = semanticBlockOwner(block.label, fn.blocks);
 */
export function semanticBlockOwner<Block extends { readonly id: string }>(
  label: string,
  blocks: readonly Block[],
): Block | undefined {
  return blocks.find(
    ({ id }) => label === id || SPLIT_PREFIXES.some((suffix) => label.startsWith(`${id}${suffix}`)),
  );
}
