import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { closeStorage } from "./closure.js";
import { buildInterference } from "./interference.js";
import { inventoryStorage } from "./inventory.js";
import { addressFormedBindings, isExposed, sharesExposedByte } from "./run-time-read-protection.js";

/**
 * A read of a run-time address may find a record, an array or a value whose address is taken.
 * Every other value is private. An inventory can ask to keep the two kinds apart.
 */

/** A record and private values in functions that never run together, and an interrupt handler. */
const SOURCE = `module Game;
import {setIRQ,restoreIRQ} from c64.system;
struct S{value:word;colour:byte;}
function tick(at:byte):void{let step:byte=at+1;poke($C205,step);poke($C206,step);}
interrupt function handler():void{tick(peek($C130));}
function build():void{let first:S={value:peekw($C300),colour:peek($C302)};pokew($C200,first.value+1);poke($C202,first.colour+1);}
function later():void{let seed:byte=peek($C121);let w:byte=seed+3;poke($C20A,w);poke($C20B,w);}
function again():void{let row:byte[2]=[peek($C122),peek($C123)];poke($C207,row[0]);poke($C208,row[1]);}
function main():void{setIRQ(&handler);build();later();again();restoreIRQ();}`;

/** Requests with the conflicts between them, for an inventory with or without that wish. */
function conflicts(separateExposed?: true) {
  const { program } = effectFixture(SOURCE).checked;
  const inventory = inventoryStorage(program, { optimizationFacts: { separateExposed } });
  const formed = addressFormedBindings(program.semantic);
  const exposed = new Map(inventory.requests.map((one) => [one.id, isExposed(one, formed)]));
  const { requests } = inventory;
  return { inventory, exposed, requests, edges: buildInterference(inventory) };
}

const key = ({ left, right }: { readonly left: string; readonly right: string }) =>
  [left, right].sort().join("|");

describe("private values and the bytes a run-time address may find", () => {
  it("should be in conflict in every pair of the two kinds, across functions and interrupts", () => {
    const { exposed, requests, edges } = conflicts(true);
    const found = new Set(edges.map(key));
    const mixed = requests.flatMap((left, index) =>
      requests.slice(index + 1).filter(({ id }) => exposed.get(left.id) !== exposed.get(id)),
    );
    expect(mixed.length).toBeGreaterThan(5);
    for (const [index, left] of requests.entries())
      for (const right of requests.slice(index + 1))
        if (exposed.get(left.id) !== exposed.get(right.id))
          expect(found.has(key({ left: left.id, right: right.id }))).toBe(true);
    // The program has storage of the interrupt too.
    expect(new Set(requests.map(({ domain }) => domain ?? "main")).size).toBeGreaterThan(1);
  });

  it("should be the only pairs that get a new conflict, and every old one should stay", () => {
    const { exposed, edges } = conflicts(true);
    const before = conflicts().edges;
    const added = edges.filter(({ reason }) => reason === "exposure");
    expect(edges.filter(({ reason }) => reason !== "exposure")).toEqual(before);
    // Two functions that never run together: without the wish these pairs are free to share.
    expect(added.length).toBeGreaterThanOrEqual(2);
    const old = new Set(before.map(key));
    for (const edge of added) {
      expect(old.has(key(edge))).toBe(false);
      expect(exposed.get(edge.left)).not.toBe(exposed.get(edge.right));
    }
  });

  it("should not be in conflict for that reason unless the inventory asks for it", () => {
    const { inventory, edges } = conflicts();
    expect("separateExposed" in inventory).toBe(false);
    expect(edges.some(({ reason }) => reason === "exposure")).toBe(false);
  });
});

describe("a finished layout", () => {
  /** A private value behind the last use of a record. */
  const TURNS = `module Game;struct S{value:word;colour:byte;}function main():void{
let first:S={value:peekw($C300),colour:peek($C302)};pokew($C200,first.value+1);poke($C202,first.colour+1);
let seed:byte=peek($C120);let w:byte=seed+3;poke($C20A,w);poke($C20B,w);}`;

  it("should be known to have a private value on an exposed byte, or not", () => {
    const input = effectFixture(TURNS, "size", false, "original");
    const { lowered, shared } = input.candidate;
    expect(sharesExposedByte(shared.certificate)).toBe(true);

    const apart = closeStorage(
      { ...lowered.inventory, separateExposed: true },
      lowered.program.storageProfile!,
      lowered.binder,
    );
    if (apart.kind !== "complete") throw new Error("Expected storage to close");
    // The wish survives every round in which storage is planned again.
    expect(apart.inventory.separateExposed).toBe(true);
    expect(sharesExposedByte(apart)).toBe(false);
  });

  it("should see an overlap that covers only the last byte of an object", () => {
    const { certificate } = effectFixture(TURNS, "size", false, "original").candidate.shared;
    const { program, requests } = certificate.inventory;
    const formed = addressFormedBindings(program.semantic);
    const record = requests.find((one) => isExposed(one, formed))!;
    const value = requests.find((one) => !isExposed(one, formed) && one.bytes === 1)!;
    const placed = (address: number) => ({
      ...certificate,
      certificate: {
        ...certificate.certificate,
        homes: certificate.certificate.homes
          .filter(({ requestId }) => requestId === record.id || requestId === value.id)
          .map((home) => ({ ...home, address: home.requestId === record.id ? 200 : address })),
      },
    });
    const found = [199, 200, 202, 203].map((at) => sharesExposedByte(placed(at)));
    expect(found).toEqual([false, true, true, false]);
  });
});
