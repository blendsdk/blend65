/** Inclusive physical address range conservatively written with unknown values. */
export interface FirmwareWriteRange {
  /** First possible written byte. */
  readonly start: number;
  /** Last possible written byte. */
  readonly end: number;
}

/** Revision-pinned effects of one compiler-reachable C64 firmware entry. */
export interface C64FirmwareEffect {
  /** Complete ROM entry address, never a RAM vector slot. */
  readonly address: number;
  /** Primary-source routine name. */
  readonly name: string;
  /** RAM writes on continuing executions only, including the hardware stack page where applicable. */
  readonly writes: readonly FirmwareWriteRange[];
  /** Program writes to these bytes or their physical MMIO mirrors invalidate the summary. */
  readonly routingState: readonly FirmwareWriteRange[];
  /** Unproved service paths or destination extent keep all memory potentially written. */
  readonly unrestricted: boolean;
  /** The bounded summary requires the selected stock-BASIC entry contract. */
  readonly requiresBasicEntry?: boolean;
  /** This alternative never resumes the interrupted program; writes on it are not readback facts. */
  readonly nonReturningPath?: "stop-restore-warm-start";
}

/** Stock-BASIC entry conditions needed by the returning firmware RAM summaries. */
export interface C64FirmwareEntryState {
  /** Explicit execution contract, not an inference from the absence of source hooks. */
  readonly kind: "stock-basic";
  /** Selected stock IRQ route and valid editor state. */
  readonly irq: {
    /** Stock service installed by the KERNAL vector table. */
    readonly serviceAddress: number;
    /** KERNAL indirection vectors, including keyboard dispatch, have their stock values. */
    readonly indirections: "stock";
    /** Complete selected editor screen allocation, including its cursor addresses. */
    readonly screen: FirmwareWriteRange;
    /** PNT/PNTR and USER are coherent with that screen and color RAM. */
    readonly editorPointers: "within-selected-screen";
    /** Cursor blink state is the valid state left by BASIC, not an arbitrary RAM byte. */
    readonly cursorBlink: "basic-entry";
    /** Stock type-ahead capacity keeps PUTQUE away from firmware vectors. */
    readonly keyboardQueueCapacity: 10;
  };
  /** Selected stock NMI route and the conditions excluding unrelated dispatch paths. */
  readonly nmi: {
    /** Stock NMINV target. */
    readonly serviceAddress: number;
    /** No active RS-232 enables. */
    readonly enabl: 0;
    /** CIA2 NMI sources are disabled; SEI alone does not establish this. */
    readonly cia2Sources: "disabled";
    /** No cartridge and no matching autostart signature in the RAM checked by A0INT. */
    readonly cartridgeSignature: "absent";
  };
}

/** The CPU's stack wraps in page one; this is a write footprint, not a nesting bound.
 * CBM-C64-PRG-1982, machine-language programming, stack and subroutine calls.
 */
const STACK = Object.freeze({ start: 0x0100, end: 0x01ff });
/** KERNAL ZP variables STATUS through BASZPT. CBM-C64-KERNAL-03, declare.
 * Broadly includes scratch, clock, editor pointers and serial/tape state.
 */
const ZERO_PAGE = Object.freeze({ start: 0x0090, end: 0x00ff });
/** Firmware buffers, keyboard queue, vectors and tape buffer.
 * CBM-C64-KERNAL-03, declare, BUF through TBUFFR.
 */
const WORKSPACE = Object.freeze({ start: 0x0200, end: 0x03ff });
/** Stock screen matrix, conservatively including its complete 1 KiB allocation.
 * CBM-C64-KERNAL-03, declare::VICSCN and editor.2::DSPP2.
 */
const SCREEN = Object.freeze({ start: 0x0400, end: 0x07ff });
/**
 * RUN/SYS entry from stock BASIC supplies the selected KERNAL vectors and
 * coherent editor state. The screen base is the stock HIBASE page.
 * CBM-C64-KERNAL-03, init::SIZE/VECTSS; editor.1::CINT/STUPT;
 * editor.2::KEY/KEY5/DSPP2/SCOLOR/SCNKEY.
 *
 * The NMI clause excludes RS-232 and cartridge dispatch at entry, not NMI
 * arrival itself. ENABL is zero, CIA2 sources are disabled, NMINV is NNMI,
 * and A0INT cannot find a cartridge signature until the program changes its
 * checked bytes. CBM-C64-KERNAL-03, init::RAMTAS/IOINIT/VECTSS/A0INT;
 * rs232nmi::NMI/NNMI/NNMI18/NNMI20.
 */
export const C64_BASIC_FIRMWARE_ENTRY: C64FirmwareEntryState = Object.freeze({
  kind: "stock-basic",
  irq: Object.freeze({
    serviceAddress: 0xea31,
    indirections: "stock",
    screen: SCREEN,
    editorPointers: "within-selected-screen",
    cursorBlink: "basic-entry",
    keyboardQueueCapacity: 10,
  }),
  nmi: Object.freeze({
    serviceAddress: 0xfe47,
    enabl: 0,
    cia2Sources: "disabled",
    cartridgeSignature: "absent",
  }),
});
/** Color RAM reached through the stock editor USER pointer.
 * CBM-C64-KERNAL-03, declare::VICCOL and editor.2::SCOLOR/DSPP2.
 */
const COLOR = Object.freeze({ start: 0xd800, end: 0xdbff });
/** Screen row/column and line-link state can redirect stock editor stores.
 * CBM-C64-KERNAL-03, declare::PNT/PNTR/LDTB1/USER; editor.2::KEY5/DSPP2.
 */
const EDITOR_POINTERS = Object.freeze({ start: 0x00d1, end: 0x00f4 });
/** HIBASE controls the editor screen page. CBM-C64-KERNAL-03, declare::HIBASE.
 */
const SCREEN_BASE = Object.freeze({ start: 0x0288, end: 0x0288 });
/** Keyboard shift dispatch is a RAM indirect jump.
 * CBM-C64-KERNAL-03, declare::KEYLOG and editor.2::CKIT1.
 */
const KEYBOARD_DISPATCH = Object.freeze({ start: 0x028f, end: 0x0290 });
/**
 * Raising XMAX can let successive PUTQUE stores reach KERNAL vectors beyond
 * the ten-byte keyboard queue. CBM-C64-KERNAL-03, declare::XMAX/KEYD;
 * editor.1::CINT; editor.2::CKIT3/PUTQUE.
 */
const KEYBOARD_QUEUE_LIMIT = Object.freeze({ start: 0x0289, end: 0x0289 });
/** BLNSW controls the cursor-blink path. CBM-C64-KERNAL-03, declare; editor.2::KEY. */
const BLINK_SWITCH = Object.freeze({ start: 0x00cc, end: 0x00cc });
/**
 * Source changes to KERNAL routing invalidate stock dispatch. Qualified vector
 * installations/restores are separately authenticated by the interrupt analysis.
 * Includes ISTOP and ICLRCH used by NNMI/NSTOP.
 * CBM-C64-KERNAL-03, declare::CINV-ISAVE; init::VECTSS;
 * rs232nmi::NNMI19/TIMB; errorhandler::NSTOP.
 */
const KERNAL_VECTORS = Object.freeze({ start: 0x0314, end: 0x0333 });
/** Returning RESTORE samples STOP into STKEY. CBM-C64-KERNAL-03, time::UD60/UD80; declare. */
const STOP_SAMPLE = Object.freeze({ start: 0x0091, end: 0x0091 });
/** ENABL gates every RS-232 NMI branch. CBM-C64-KERNAL-03, declare; rs232nmi::NNMI20. */
const RS232_ENABLE = Object.freeze({ start: 0x02a1, end: 0x02a1 });
/**
 * CIA2's interrupt-control register is a premise dependency, not a RAM write
 * recorded in the footprint. CBM-C64-KERNAL-03, init::IOINIT; rs232nmi::NNMI10/NMIRTI.
 * All register mirrors are matched by the shared C64 I/O address-decoding helper.
 */
const CIA2_INTERRUPT_CONTROL = Object.freeze({ start: 0xdd0d, end: 0xdd0d });
/**
 * A0INT checks all five signature bytes before dispatching through ($8002).
 * A program image or store can create that signature even without a cartridge.
 * CBM-C64-KERNAL-03, init::A0INT/TBLA0R; rs232nmi::NNMI18.
 */
export const C64_AUTOSTART_SIGNATURE = Object.freeze({
  /** First RAM byte compared by A0INT. */
  start: 0x8004,
  /** Last RAM byte compared by A0INT, inclusive. */
  end: 0x8008,
  /** Exact five-byte cartridge marker; a single differing byte excludes this dispatch. */
  bytes: Object.freeze([0xc3, 0xc2, 0xcd, 0x38, 0x30]),
});
/** SETLFS directly assigns LA/SA/FA. CBM-C64-KERNAL-03, init::SETLFS; declare.
 */
const FILE_SELECTION = Object.freeze({ start: 0x00b8, end: 0x00ba });
/** SETNAM assigns FNLEN. CBM-C64-KERNAL-03, init::SETNAM; declare.
 */
const NAME_LENGTH = Object.freeze({ start: 0x00b7, end: 0x00b7 });
/** SETNAM assigns FNADR. CBM-C64-KERNAL-03, init::SETNAM; declare.
 */
const NAME_POINTER = Object.freeze({ start: 0x00bb, end: 0x00bc });
/** LOAD dispatches through the RAM ILOAD hook.
 * CBM-C64-KERNAL-03, declare::ILOAD and load::LOAD.
 */
const LOAD_DISPATCH = Object.freeze({ start: 0x0330, end: 0x0331 });

/**
 * Complete current direct emitter/stock-predecessor inventory for KERNAL 901227-03.
 * Other addresses have no summary. SETNAM/SETLFS push no private frame; STACK
 * conservatively includes their caller's JSR. Restore-only EA81 reads, but does
 * not write, its existing IRQ frame. Neither property proves a whole-program
 * stack peak or an external arrival/completion bound.
 *
 * These are RAM-only effects on continuing executions. They are never a
 * no-device-effect summary: KEY changes the $0001 cassette-motor bit, scans
 * through $DC00, may change $D018 and reads $DC0D to acknowledge IRQ; NNMI
 * also accesses $DD0D. An omitted device address proves nothing about device
 * reads/writes, order, banking, flags or timing. CBM-C64-KERNAL-03,
 * editor.2::KEY4/KL24/SCNKEY/SWITCH/KPREND; time::UD60; rs232nmi::NNMI10/NMIRTI.
 *
 * With the stock-BASIC NMI entry conditions intact, the returning RESTORE
 * path only pushes page-one frames and may write STKEY through UD60. A0INT
 * and the non-STOP NSTOP branch write no RAM. STOP+RESTORE instead reaches
 * TIMB and JMP ($A002); that path terminates this program, so it cannot
 * supply a later program read. If routing premises are lost, no such
 * termination or returning-write bound is claimed.
 * CBM-C64-KERNAL-03, init::A0INT; time::UD60/UD80;
 * errorhandler::NSTOP/STOP2; rs232nmi::NNMI18/NNMI19/NNMI20/NMIRTI/TIMB.
 */
export const C64_FIRMWARE_EFFECTS: readonly C64FirmwareEffect[] = Object.freeze([
  Object.freeze({
    address: 0xea31,
    name: "KEY",
    writes: Object.freeze([ZERO_PAGE, STACK, WORKSPACE, SCREEN, COLOR]),
    routingState: Object.freeze([
      EDITOR_POINTERS,
      SCREEN_BASE,
      BLINK_SWITCH,
      KEYBOARD_DISPATCH,
      KEYBOARD_QUEUE_LIMIT,
      KERNAL_VECTORS,
    ]),
    unrestricted: false,
    requiresBasicEntry: true,
  }),
  Object.freeze({
    address: 0xea81,
    name: "KPREND.restore",
    writes: Object.freeze([]),
    routingState: Object.freeze([]),
    unrestricted: false,
  }),
  Object.freeze({
    address: 0xfe47,
    name: "NNMI",
    writes: Object.freeze([STACK, STOP_SAMPLE]),
    routingState: Object.freeze([
      RS232_ENABLE,
      CIA2_INTERRUPT_CONTROL,
      C64_AUTOSTART_SIGNATURE,
      KERNAL_VECTORS,
    ]),
    unrestricted: false,
    requiresBasicEntry: true,
    nonReturningPath: "stop-restore-warm-start",
  }),
  Object.freeze({
    address: 0xffba,
    name: "SETLFS",
    writes: Object.freeze([FILE_SELECTION, STACK]),
    routingState: Object.freeze([]),
    unrestricted: false,
  }),
  Object.freeze({
    address: 0xffbd,
    name: "SETNAM",
    writes: Object.freeze([NAME_LENGTH, NAME_POINTER, STACK]),
    routingState: Object.freeze([]),
    unrestricted: false,
  }),
  Object.freeze({
    address: 0xffd5,
    name: "LOAD",
    writes: Object.freeze([ZERO_PAGE, STACK, WORKSPACE, SCREEN, COLOR]),
    routingState: Object.freeze([LOAD_DISPATCH, EDITOR_POINTERS, SCREEN_BASE, KEYBOARD_DISPATCH]),
    // X/Y name a start, not a maximum length. Until the trusted-media extent
    // and actual argument setup are authenticated together, every destination
    // remains possible. CBM-C64-KERNAL-03, load::LD40-LD64/LD179.
    unrestricted: true,
  }),
]);
