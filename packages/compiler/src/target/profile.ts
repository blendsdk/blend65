import { projectDiagnostic, PROJECT_CODES } from "../project/diagnostics.js";
import type { ProjectDiagnostic } from "../project/types.js";
import type { StorageProfile } from "../storage/storage-types.js";
import { C64_RESIDENT_PROFILES, selectC64KernalFacts } from "../profile/c64-kernal.js";
import type { C64KernalProfileId } from "../profile/c64-kernal.js";
import { ACME_097, createC64KernalMachine, CBM_D64, CBM_PRG } from "./c64-kernal.js";
import type { C64MachineFacts, PackagerFacts, SerializerFacts } from "./c64-kernal.js";
import { NMOS_6510 } from "./nmos6510.js";
import type { CpuFacts } from "./nmos6510.js";
import { C64_BASIC_FIRMWARE_ENTRY, C64_FIRMWARE_EFFECTS } from "./c64-firmware-effects.js";
import type { C64FirmwareEffect, C64FirmwareEntryState } from "./c64-firmware-effects.js";

/** The firmware entry contracts qualified for the selected C64 profile. */
export type InterruptVariantId =
  | "c64_kernal_cinv_chain"
  | "c64_kernal_cinv_exclusive"
  | "c64_kernal_nminv_chain"
  | "c64_kernal_nminv_exclusive"
  | "c64_raw_irq";

/** Fixed entry and exit duties for one interrupt handler variant. */
export interface InterruptVariantFacts {
  /** Selected stock predecessor at a proved cooperative capture.
   * CBM-C64-KERNAL-03, init::VECTSS selects KEY ($EA31) and NNMI ($FE47).
   */
  readonly stockServiceAddress?: number;
  /** Profile-stable variant identity. */
  readonly id: InterruptVariantId;
  /** Owner of the A/X/Y save on this route. */
  readonly registerSaveOwner: "firmware" | "compiler";
  /** Live hardware-stack bytes when the source body begins. */
  readonly handlerEntryStackBytes: 6 | 7;
  /** Blend65 statements always begin with decimal mode clear. */
  readonly decimalModeOnBodyEntry: "binary";
  /** Whether entry status is restored before chaining or by final RTI. */
  readonly entryStatusPolicy: "preserve-before-chain" | "restore-by-rti";
  /** Outgoing route after the source body finishes. */
  readonly terminal: "jump-saved-vector" | "jump-firmware-tail" | "rti";
  /** Exact firmware restore entry, when the terminal uses one. */
  readonly terminalAddress?: number;
  /** Static predecessor-link size; zero when the prior vector is not chained. */
  readonly staticLinkBytes: 0 | 2;
  /** Largest legal low byte for a two-byte NMOS indirect-jump link. */
  readonly staticLinkLowByteMax?: 0xfe;
}

/** One typed platform operation which consumes an interrupt handler address. */
export interface InterruptSinkFacts {
  /** Source-visible qualified capability name. */
  readonly capability: string;
  /** Exact source value kind accepted by this operation. */
  readonly acceptedSourceKind: "interrupt-handler";
  /** Handler entry ABI selected by this sink. */
  readonly variant: InterruptVariantId;
  /** Domain in which the installed handler may run. */
  readonly domain: "irq" | "nmi";
  /** Hardware source participating in preemption proof. */
  readonly source: "irq" | "nmi";
  /** Whether hardware masks this same source before the handler can execute. */
  readonly masksSelfOnEntry: boolean;
  /** External upper bound when the source can retrigger during one entry. */
  readonly externalReentryBound: "unbounded";
  /** Firmware or raw hardware vector updated by this sink. */
  readonly vector: 0x0314 | 0x0318 | 0xfffe;
}

/** Closed interrupt routes in the selected profile's ownership mode. */
export interface InterruptProfileFacts {
  /** Machine entry/exit variants; only reachable ownership routes are present. */
  readonly variants: readonly InterruptVariantFacts[];
  /** Typed source operations selecting those variants. */
  readonly sinks: readonly InterruptSinkFacts[];
}

/** Fully composed facts for one of the nine C64 resident build targets. */
export interface TargetProfile {
  /** Revision-pinned firmware write effects; absent entries remain unrestricted. */
  readonly firmwareEffects: readonly C64FirmwareEffect[];
  /** Stock-BASIC firmware entry conditions; absent on firmware-takeover profiles. */
  readonly firmwareEntryState: C64FirmwareEntryState | null;
  /** Qualified profile identity. */
  readonly id: C64KernalProfileId;
  /** Selected processor facts. */
  readonly cpu: CpuFacts;
  /** Selected C64 machine and firmware facts. */
  readonly machine: C64MachineFacts;
  /** Selected terminal assembly serializer. */
  readonly serializer: SerializerFacts;
  /** Selected loadable artifact packager. */
  readonly packager: PackagerFacts;
  /** Resources available to static function-storage allocation. */
  readonly storage: StorageProfile & {
    /** Exact closed target identity carried through allocation and certification. */
    readonly profileId: C64KernalProfileId;
  };
  /** Finite firmware interrupt routes available on this target. */
  readonly interrupts: InterruptProfileFacts;
}

/** Complete selected target, or a terminal unknown-profile diagnostic. */
export type TargetProfileResult =
  | { readonly kind: "complete"; readonly profile: TargetProfile }
  | { readonly kind: "error"; readonly diagnostics: readonly ProjectDiagnostic[] };

/** CPU and tool contracts shared by every complete selected identity. */
const COMMON_PROFILE: Omit<
  TargetProfile,
  "id" | "machine" | "storage" | "interrupts" | "firmwareEffects" | "firmwareEntryState"
> = Object.freeze({
  cpu: NMOS_6510,
  serializer: ACME_097,
  packager: CBM_PRG,
});

/**
 * Cooperative KERNAL entry selects the stock 901227-03 services as the base
 * predecessors of the ordered link analysis. Its null predecessor names this
 * selected route; it is not inferred from reset history or a wrapper's name.
 * The physical capture and its live-word integrity remain separate proofs.
 * CBM-C64-KERNAL-03, init::VECTSS, KEY and NNMI vector entries.
 */
const COOPERATIVE_INTERRUPTS: InterruptProfileFacts = Object.freeze({
  variants: Object.freeze([
    Object.freeze({
      id: "c64_kernal_cinv_chain",
      stockServiceAddress: 0xea31,
      registerSaveOwner: "firmware",
      handlerEntryStackBytes: 7,
      decimalModeOnBodyEntry: "binary",
      entryStatusPolicy: "preserve-before-chain",
      terminal: "jump-saved-vector",
      staticLinkBytes: 2,
      staticLinkLowByteMax: 0xfe,
    }),
    Object.freeze({
      id: "c64_kernal_cinv_exclusive",
      registerSaveOwner: "firmware",
      handlerEntryStackBytes: 6,
      decimalModeOnBodyEntry: "binary",
      entryStatusPolicy: "restore-by-rti",
      terminal: "jump-firmware-tail",
      terminalAddress: 0xea81,
      staticLinkBytes: 0,
    }),
    Object.freeze({
      id: "c64_kernal_nminv_chain",
      stockServiceAddress: 0xfe47,
      registerSaveOwner: "compiler",
      handlerEntryStackBytes: 7,
      decimalModeOnBodyEntry: "binary",
      entryStatusPolicy: "preserve-before-chain",
      terminal: "jump-saved-vector",
      staticLinkBytes: 2,
      staticLinkLowByteMax: 0xfe,
    }),
    Object.freeze({
      id: "c64_kernal_nminv_exclusive",
      registerSaveOwner: "compiler",
      handlerEntryStackBytes: 6,
      decimalModeOnBodyEntry: "binary",
      entryStatusPolicy: "restore-by-rti",
      terminal: "rti",
      staticLinkBytes: 0,
    }),
  ]),
  sinks: Object.freeze([
    Object.freeze({
      capability: "c64.system.setIRQ",
      acceptedSourceKind: "interrupt-handler",
      variant: "c64_kernal_cinv_chain",
      domain: "irq",
      source: "irq",
      masksSelfOnEntry: true,
      externalReentryBound: "unbounded",
      vector: 0x0314,
    }),
    Object.freeze({
      capability: "c64.system.setIRQExclusive",
      acceptedSourceKind: "interrupt-handler",
      variant: "c64_kernal_cinv_exclusive",
      domain: "irq",
      source: "irq",
      masksSelfOnEntry: true,
      externalReentryBound: "unbounded",
      vector: 0x0314,
    }),
    Object.freeze({
      capability: "c64.system.setNMI",
      acceptedSourceKind: "interrupt-handler",
      variant: "c64_kernal_nminv_chain",
      domain: "nmi",
      source: "nmi",
      masksSelfOnEntry: false,
      externalReentryBound: "unbounded",
      vector: 0x0318,
    }),
    Object.freeze({
      capability: "c64.system.setNMIExclusive",
      acceptedSourceKind: "interrupt-handler",
      variant: "c64_kernal_nminv_exclusive",
      domain: "nmi",
      source: "nmi",
      masksSelfOnEntry: false,
      externalReentryBound: "unbounded",
      vector: 0x0318,
    }),
  ]),
});

/**
 * Raw takeover routing replaces the cooperative maps. Only the raw IRQ source sink is
 * exposed; the startup default NMI entry is compiler-owned and has no source installer.
 */
const TAKEOVER_INTERRUPTS: InterruptProfileFacts = Object.freeze({
  variants: Object.freeze([
    Object.freeze({
      id: "c64_raw_irq",
      registerSaveOwner: "compiler",
      handlerEntryStackBytes: 6,
      decimalModeOnBodyEntry: "binary",
      entryStatusPolicy: "restore-by-rti",
      terminal: "rti",
      staticLinkBytes: 0,
    }),
  ]),
  sinks: Object.freeze([
    Object.freeze({
      capability: "c64.system.setRawIRQ",
      acceptedSourceKind: "interrupt-handler",
      variant: "c64_raw_irq",
      domain: "irq",
      source: "irq",
      masksSelfOnEntry: true,
      externalReentryBound: "unbounded",
      vector: 0xfffe,
    }),
  ]),
});

/** Compose the closed fact rows once; selection never creates mutable or partial profiles. */
const PROFILES: readonly TargetProfile[] = Object.freeze(
  C64_RESIDENT_PROFILES.map((facts) =>
    Object.freeze({
      ...COMMON_PROFILE,
      id: facts.id,
      machine: createC64KernalMachine(facts),
      packager: facts.profileKind === "d64" ? CBM_D64 : CBM_PRG,
      storage: Object.freeze({
        zeroPage: Object.freeze([Object.freeze({ start: 0x02, end: 0x8f })]),
        // Provisional homes use the shared range. Platform layout supplies its
        // remaining non-emitted suffix before the final storage certificate is used.
        ram: Object.freeze([Object.freeze({ start: 0x0801, end: 0xcfff })]),
        hardwareStackCapacity: 0x100,
        hardwareStackReserve: facts.ownership === "cooperative" ? 20 : 0,
        startupStackBytes: 1,
        // Takeover always installs a default IRQ frame (4 bytes: 3 CPU + PHA)
        // and a default NMI frame (3 CPU bytes). The closure adds the NMI frame
        // unconditionally and the IRQ frame only while no source route replaces it.
        ...(facts.ownership === "takeover"
          ? { defaultIrqStackBytes: 4, defaultNmiStackBytes: 3 }
          : {}),
        profileId: facts.id,
      }),
      interrupts: facts.ownership === "cooperative" ? COOPERATIVE_INTERRUPTS : TAKEOVER_INTERRUPTS,
      firmwareEffects: facts.ownership === "cooperative" ? C64_FIRMWARE_EFFECTS : Object.freeze([]),
      firmwareEntryState: facts.ownership === "cooperative" ? C64_BASIC_FIRMWARE_ENTRY : null,
    }),
  ),
);

/**
 * Select the exact admitted target without fallback or partial composition.
 * @param profileId Complete qualified profile identifier.
 * @returns The composed profile, or one terminal diagnostic.
 * @example selectTargetProfile("c64-pal-prg-kernal-6581").kind === "complete"
 */
export function selectTargetProfile(profileId: string): TargetProfileResult {
  const profile = PROFILES.find(({ id }) => id === profileId);
  if (profile !== undefined) return Object.freeze({ kind: "complete", profile });
  return Object.freeze({
    kind: "error",
    diagnostics: Object.freeze([
      projectDiagnostic(
        PROJECT_CODES.profile,
        `Target profile '${profileId}' is not a complete qualified profile ID — choose one of: ${PROFILES.map(({ id }) => id).join(", ")}`,
        null,
      ),
    ]),
  });
}

/**
 * Whether a program runs as a PRG next to the stock KERNAL: BASIC starts it, the KERNAL owns the
 * vectors, and CPU, zero page, VIC and CIA addresses are the same on every such machine. The SID
 * model makes no difference. Takeover and disk images start or load differently.
 * @param profile Selected target profile.
 * @returns False for any profile that lacks one of these facts.
 * @example isKernalPrg({ id: "c64-ntsc-prg-kernal-8580" }) // true
 */
export function isKernalPrg({ id }: { readonly id: string }): boolean {
  const facts = selectC64KernalFacts(id);
  return facts?.ownership === "cooperative" && facts.profileKind === "prg";
}

/**
 * Whether a KERNAL PRG also runs with PAL raster timing. Rules that count clocks per raster line
 * need this. Rules that need only {@link isKernalPrg} ask for it as well until their output has
 * been checked on NTSC.
 * @param profile Selected target profile.
 * @returns False for NTSC and for every profile that is not a KERNAL PRG.
 * @example isPalKernalPrg({ id: "c64-pal-prg-kernal-8580" }) // true
 */
export function isPalKernalPrg(profile: { readonly id: string }): boolean {
  return isKernalPrg(profile) && selectC64KernalFacts(profile.id)?.video === "pal";
}
