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

Two causes rank too high by number of units, because of how the units are written: a function that is called once, and a
value that is read but not used.
