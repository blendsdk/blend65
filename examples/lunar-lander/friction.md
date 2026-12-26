# Authoring notes

| Intent                                                                  | Diagnostic or behavior                                                                                               | Workaround used                                                                                                                                                                                                 |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Select a separate VIC bank and use `vicSpriteBlock` for the ship there. | Build reported `E10273`: `$4400` was outside the expected bank `$0–$3fff` despite the game's bank selection.         | Pin both 64-byte shapes at the start of the selected `$8000` bank. Derive their pointer bytes from the placed addresses relative to that bank. These are explicit layout choices, not automatic VIC validation. |
| Use the default `$0400` matrix and `$2000` bitmap instead.              | Build reported `E10273` for the placed matrix, then for the placed bitmap when the matrix was addressed with `poke`. | Keep the separate bank.                                                                                                                                                                                         |
| Put the mutable matrix at the bank base with constant sprites after it. | `E10273` for the matrix at `$4000` and again at `$8000` with that ordering.                                          | Place the constant sprites first and reserve `$8800` for the matrix and `$A000` for the bitmap.                                                                                                                 |

The drawing buffers have no initializers. The game draws all visible cells
and assigns every collision height before the first flight. The large-array
and uninitialized-array warnings are intentional. The [replay](replay.md)
checks the visible results in VICE.
