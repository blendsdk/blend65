# Fourteen small units

The first step of the ladder and the fixed yardstick: measure them again after every code-generation change.

- `units/`: the Blend65 sources. Each `main` reads three inputs from `$C000-$C002` forever, calls the unit and publishes
  the result.
- `hand/*.asm`: the hand-written versions for ACME, as a subroutine and joined into the loop, with a reason at each
  changed line. They are a benchmark; the compiler never contains or recognizes them.
- `hand/table.md`: bytes, cycles and causes per unit, measured at `683c53e4`.
- `hand/compare.py` with `sim.c`: runs both versions on the same inputs. `LADDER_BUILDS` names the directory with our
  builds, as `<unit>-c64-pal-prg-kernal-6581-<mode>` with `.asm`, `.labels`, `.memory.json` and `.prg`. `--errors` plants
  one error per unit.
- `hand/better.asm`: shorter or faster loops that the verifier found. For seven units (`cell-address`, `fill-tile`,
  `hit-test`, `move-enemies`, `move-fraction`, `range-test`, `two-digits`) they are now the benchmark: `size` together is
  557 B instead of 568 B. The three for `clamp-signed`, `joystick` and `timer-state` do not count, because they need
  variables that start at 0 and these sources do not say so.
- `hand/verification.md`: the independent check with another simulator: about 3.6 million passes, no differences in the
  loops, and 317 of 319 planted changes caught (the other two change no result). Not checked: our `speed` builds, the
  division over causes, and VICE.

**Condition.** The `size` functions of `copy-text` and `fill-tile` store in descending order. They equal the source only
when the index stays inside the array, because a store past it can reach hardware registers. A compiler may reverse the
order, or build the pointer once, only with that proof. In the joined loops the index is in range.

Two causes rank too high by number of units, because of how the units are written: a function that is called once, and a
value that is read but not used.
