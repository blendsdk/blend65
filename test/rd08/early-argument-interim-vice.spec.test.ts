import { buildProject } from '@blend65/compiler';
import { describe, expect, it } from 'vitest';
import { readProfileArtifacts, withProfileProject } from '../rd05/profile-fixture.js';
import {
  libraryEntry,
  libraryFunctionBytes,
  withLibraryVice,
} from '../rd05/source-library-fixture.js';

const PROFILE = 'c64-pal-prg-kernal-6581';
const MODES = ['size', 'balanced', 'speed'] as const;

/** Only the final sampled address differs between the three-byte calls. */
function threeByteSource(last: number): string {
  const address = last.toString(16).toUpperCase().padStart(4, '0');
  return `module Game;
function deliver(first: byte, second: byte, third: byte): void {
  poke($C120, first);
  poke($C121, second);
  poke($C122, third);
}
function adjust(value: byte): byte { return value + 1; }
function main(): void {
  deliver(byte(peek($C100)), byte(peek($0ADC)), byte(peek($${address})));
}`;
}

const STATUS_SOURCE = `module Game;
function deliver(first: byte, second: byte): void {
  asm_php();
  poke($C122, peek($01F6));
  poke($C120, first);
  poke($C121, second);
  asm_plp();
}
function adjust(value: byte): byte { return value + 1; }
function main(): void {
  deliver(adjust(byte(peek($C100))), byte(peek($0ADB)));
}`;

/** A sampled byte may become private storage, but only after its first load. */
function checkSamples(
  hits: readonly number[],
  samples: readonly { address: number; load: number; store: number }[],
): number {
  let previous = -1;
  for (const { address, load, store } of samples) {
    const label = `input $${address.toString(16)}`;
    const firstLoad = hits.indexOf(load);
    expect(firstLoad, label).toBeGreaterThan(previous);
    expect(hits.slice(0, firstLoad), label).not.toContain(store);
    previous = firstLoad;
  }
  return previous;
}

/** Trace from main, after startup has finished using memory and before any argument runs. */
async function checkDelivery(
  optimization: (typeof MODES)[number],
  last: 0x0002 | 0x008f | 'status',
): Promise<void> {
  const source = last === 'status' ? STATUS_SOURCE : threeByteSource(last);
  const inputs: readonly [number, number][] =
    last === 'status'
      ? [
          [0xc100, 0x35],
          [0x0adb, 0x9a],
        ]
      : [
          [0xc100, 0x35],
          [0x0adc, 0x9a],
          [last, 0x47],
        ];

  await withProfileProject(source, PROFILE, async project => {
    const built = await buildProject({ project, optimization });
    if (built.kind !== 'success') throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
      const caller = await monitor.readCpuRegisters();
      await stopAt(libraryEntry(artifacts, 'src/game.blend::Game.main'));
      if (last === 'status' && optimization === 'balanced') {
        expect((await monitor.readCpuRegisters()).sp).toBe(0xf6);
      }
      await monitor.writeMemory(0xc120, Uint8Array.of(0xaa, 0xbb, 0x55));
      for (const [address, value] of inputs) {
        await monitor.writeMemory(address, Uint8Array.of(value));
      }

      const samples = [];
      for (const [address] of inputs) {
        const load = await monitor.setAccessTracepoint(address, 'load');
        const store = await monitor.setAccessTracepoint(address, 'store');
        samples.push({ address, load, store });
      }
      const first = await monitor.setAccessTracepoint(0xc120, 'store');
      const second = await monitor.setAccessTracepoint(0xc121, 'store');
      const third = await monitor.setAccessTracepoint(0xc122, 'store');
      const stores = last === 'status' ? [third, first, second] : [first, second, third];
      monitor.takeCheckpointHits();

      const hits: number[] = [];
      let stack: { push: number; read: number } | undefined;
      let literal: Uint8Array | undefined;
      if (last === 'status') {
        const deliverName = 'src/game.blend::Game.deliver';
        const deliver = libraryEntry(artifacts, deliverName);
        await stopAt(deliver);
        hits.push(...monitor.takeCheckpointHits());
        const beforePhp = await monitor.readCpuRegisters();
        if (optimization === 'balanced') {
          expect(beforePhp.sp).toBe(0xf4);
          expect(beforePhp.p & 0x82).toBe(0x80);
          const represented = beforePhp.p & 0xcf;
          const pushAddress = 0x0100 + beforePhp.sp;
          const literalAddress = 0x01f6;
          literal = await monitor.readMemory(literalAddress, literalAddress);
          expect(await monitor.readMemory(deliver, deliver)).toEqual(Uint8Array.of(0x08));
          // Start tracing after JSR, so only PHP can supply the expected stack write.
          const push = await monitor.setAccessTracepoint(pushAddress, 'store');
          await stopAt(deliver + 1);
          const afterPhp = await monitor.readCpuRegisters();
          expect(afterPhp.sp).toBe(beforePhp.sp - 1);
          expect(afterPhp.p & 0xcf).toBe(represented);
          expect(await monitor.readMemory(pushAddress, pushAddress)).toEqual(
            Uint8Array.of(represented | 0x30),
          );
          expect(await monitor.readMemory(literalAddress, literalAddress)).toEqual(literal);

          // Trace only after the monitor reads, and stop before RTS reads the return address.
          const read = await monitor.setAccessTracepoint(literalAddress, 'load');
          const receiver = libraryFunctionBytes(artifacts, deliverName);
          expect(receiver.slice(-2)).toEqual([0x28, 0x60]);
          await stopAt(deliver + receiver.length - 1);
          const afterPlp = await monitor.readCpuRegisters();
          expect(afterPlp.sp).toBe(beforePhp.sp);
          expect(afterPlp.p & 0xcf).toBe(represented);
          const receiverHits = monitor.takeCheckpointHits();
          hits.push(...receiverHits);
          const statusAccesses = [push, read, ...stores];
          expect(receiverHits.filter(id => statusAccesses.includes(id))).toEqual(statusAccesses);
          await monitor.deleteCheckpoint(push);
          await monitor.deleteCheckpoint(read);
        } else {
          expect(beforePhp.sp).toBe(0xf6);
          // Start here so earlier calls using the same stack byte cannot stand in for PHP.
          stack = {
            push: await monitor.setAccessTracepoint(0x01f6, 'store'),
            read: await monitor.setAccessTracepoint(0x01f6, 'load'),
          };
        }
      }
      await stopAt(0xe147);
      const finalHits = monitor.takeCheckpointHits();
      hits.push(...finalHits);
      if (stack) {
        await monitor.deleteCheckpoint(stack.push);
        await monitor.deleteCheckpoint(stack.read);
        const push = finalHits.indexOf(stack.push);
        const read = finalHits.indexOf(stack.read);
        expect(push).toBeGreaterThanOrEqual(0);
        expect(read).toBeGreaterThan(push);
        expect(finalHits.indexOf(third)).toBeGreaterThan(read);
      }
      for (const { load, store } of samples) {
        await monitor.deleteCheckpoint(load);
        await monitor.deleteCheckpoint(store);
      }
      for (const store of stores) await monitor.deleteCheckpoint(store);

      const returned = await monitor.readCpuRegisters();
      expect(returned.p & 0x0c).toBe(caller.p & 0x0c);
      expect(returned.sp).toBe((caller.sp + 2) & 0xff);
      const lastLoad = checkSamples(hits, samples);
      expect(hits.filter(id => stores.includes(id))).toEqual(stores);
      expect(hits.findIndex(id => stores.includes(id))).toBeGreaterThan(lastLoad);

      const output = await monitor.readMemory(0xc120, 0xc122);
      if (last === 'status') {
        expect([...output.slice(0, 2)]).toEqual([0x36, 0x9a]);
        if (optimization === 'balanced') {
          expect(output.slice(2)).toEqual(literal);
        } else {
          // PHP at this receiver saves the second byte's N/Z at $01F6.
          const status = output.at(2);
          if (status === undefined) throw new Error('Missing saved status at $C122');
          expect(status & 0x82).toBe(0x80);
        }
      } else {
        expect([...output]).toEqual([0x35, 0x9a, 0x47]);
      }
    });
  });
}

describe.sequential('Ordered byte arguments on PAL/6581', () => {
  for (const optimization of MODES) {
    // Earlier arguments must leave both unread inputs intact, including the zero-page byte.
    it.each([0x0002, 0x008f] as const)(
      `${optimization}: delivers three bytes in order with final input at address %i`,
      async last => checkDelivery(optimization, last),
      180_000,
    );

    // The nested call must not replace the flags that this receiver observes after delivery.
    it(
      `${optimization}: delivers the adjusted byte and preserves the second byte's N/Z for PHP`,
      async () => checkDelivery(optimization, 'status'),
      180_000,
    );
  }
});
