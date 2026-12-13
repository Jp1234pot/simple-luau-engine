# Luau Opcode Register Effects (Bytecode v3-v6)

**Status:** semantic reference for review; not an implementation contract until reviewed against the pinned upstream sources and the engine's supported bytecode versions.

**Scope:** every opcode currently registered by `src/core/registry.ts` (codes 0-82). This document describes direct register reads/writes, register-range effects, upvalue effects, and operations that may execute user code. It does not implement reaching definitions or liveness.

## Version scope

The engine currently accepts bytecode versions 3 through 6. Upstream Luau's version history identifies the relevant additions:

- v3: `FORGPREP`, `JUMPXEQK*`, and the revised `FORGLOOP` AUX encoding.
- v4: prototype flags/type information and `IDIV`/`IDIVK`.
- v5: `SUBRK`/`DIVRK` and vector constants.
- v6: `FASTCALL3`.

The opcode IDs and layouts below are checked against the v6-target upstream bytecode header, VM implementation, VM numeric-loop helper, and compiler-side bytecode validator. The upstream reference snapshot is pinned to `2e54214274668ad5630a103ddcdaf034eb29f01d`, whose header sets `LBC_VERSION_TARGET = 6`. That snapshot also contains experimental later-version entries, but this table is restricted to the engine's registered opcode IDs 0-82 and the v3-v6 features. Newer opcodes after ID 82 are outside this engine's registry and outside this table.

## Effect notation

- `A`, `B`, `C`: instruction fields. An AUX register is written `AUX[0]` or `AUX[1]`.
- `R[x..y]`: inclusive register range.
- `top`: the VM's current stack top. It is runtime state, not a statically fixed register index.
- `Nret`: actual result count produced by a call.
- `Nvar`: actual number of extra arguments available to `GETVARARGS`.
- `N`: `FORGLOOP` variable count encoded in the low 8 bits of AUX.
- **May-write** means a register is changed on at least one valid execution path, even if another path leaves it unchanged.
- **Indirect clobber** means arbitrary user code can run and may mutate an open register that has been captured by reference. It is not a direct write encoded by the instruction.

All ranges must be checked against the prototype's `maxStackSize`. Never silently truncate an invalid range.

## Opcode table

| Code | Opcode | Direct register reads | Direct register writes | Additional effects / clobbers |
|---:|---|---|---|---|
| 0 | `NOP` | — | — | None. |
| 1 | `BREAK` | — | — | Debugger operation; no register effect. |
| 2 | `LOADNIL` | — | `A` | Defines A as nil. |
| 3 | `LOADB` | — | `A` | Defines A as boolean; C also controls the short skip. |
| 4 | `LOADN` | — | `A` | Defines A as an immediate number. |
| 5 | `LOADK` | — | `A` | Defines A from the constant table. |
| 6 | `MOVE` | `B` | `A` | Read-before-write when A and B alias. |
| 7 | `GETGLOBAL` | — | `A` | Global lookup can invoke `__index` on the environment; indirect clobber of open REF-captured registers is possible. |
| 8 | `SETGLOBAL` | `A` | — | Global assignment can invoke `__newindex`; indirect clobber is possible. |
| 9 | `GETUPVAL` | upvalue `B` | `A` | Reads the current function's upvalue slot. |
| 10 | `SETUPVAL` | `A` | upvalue `B` | Writes the current function's upvalue slot; this is not a direct write to a local register. |
| 11 | `CLOSEUPVALS` | — | — | Closes open upvalues backed by registers `R[A..maxStackSize-1]`. Storage/lifetime boundary, not a register-value definition. |
| 12 | `GETIMPORT` | — | `A` | Loads the import path result into A. Slow import resolution may perform environment/table lookup; conservatively treat as potentially invoking user code. |
| 13 | `GETTABLE` | `B, C` | `A` | Table lookup may invoke `__index`; indirect clobber is possible. |
| 14 | `SETTABLE` | `A, B, C` | — | Table assignment may invoke `__newindex`; indirect clobber is possible. |
| 15 | `GETTABLEKS` | `B` | `A` | Constant-key lookup may invoke `__index`; indirect clobber is possible. |
| 16 | `SETTABLEKS` | `A, B` | — | Constant-key assignment may invoke `__newindex`; indirect clobber is possible. |
| 17 | `GETTABLEN` | `B` | `A` | Integer-key lookup may invoke `__index`; indirect clobber is possible. |
| 18 | `SETTABLEN` | `A, B` | — | Integer-key assignment may invoke `__newindex`; indirect clobber is possible. |
| 19 | `NEWCLOSURE` | Capture descriptors (see below) | `A` | Followed by exactly the child prototype's upvalue-count capture descriptors. These descriptors are consumed by closure creation, not ordinary executable instructions. |
| 20 | `NAMECALL` | `B` | `A, A+1` | A receives the method function; A+1 receives self. May invoke `__index`/`__namecall`; indirect clobber is possible. Read B before writes because B may alias A or A+1. |
| 21 | `CALL` | `A` and argument range (below) | result range (below) | Generic call; may invoke arbitrary user code and indirectly mutate any open REF-captured register reachable by the callee. May use `__call` if A is not a function. |
| 22 | `RETURN` | return range (below) | — | Terminates this function frame. |
| 23 | `JUMP` | — | — | Unconditional control transfer. |
| 24 | `JUMPBACK` | — | — | Unconditional loop/safepoint transfer. |
| 25 | `JUMPIF` | `A` | — | Conditional control transfer. |
| 26 | `JUMPIFNOT` | `A` | — | Conditional control transfer. |
| 27 | `JUMPIFEQ` | `A, AUX[0]` | — | Equality may invoke `__eq`; indirect clobber is possible. |
| 28 | `JUMPIFLE` | `A, AUX[0]` | — | Comparison may invoke a comparison metamethod; indirect clobber is possible. |
| 29 | `JUMPIFLT` | `A, AUX[0]` | — | Comparison may invoke a comparison metamethod; indirect clobber is possible. |
| 30 | `JUMPIFNOTEQ` | `A, AUX[0]` | — | Equality may invoke `__eq`; indirect clobber is possible. |
| 31 | `JUMPIFNOTLE` | `A, AUX[0]` | — | Comparison may invoke a comparison metamethod; indirect clobber is possible. |
| 32 | `JUMPIFNOTLT` | `A, AUX[0]` | — | Comparison may invoke a comparison metamethod; indirect clobber is possible. |
| 33 | `ADD` | `B, C` | `A` | Arithmetic metamethod may run; indirect clobber is possible. |
| 34 | `SUB` | `B, C` | `A` | Arithmetic metamethod may run; indirect clobber is possible. |
| 35 | `MUL` | `B, C` | `A` | Arithmetic metamethod may run; indirect clobber is possible. |
| 36 | `DIV` | `B, C` | `A` | Arithmetic metamethod may run; indirect clobber is possible. |
| 37 | `MOD` | `B, C` | `A` | Arithmetic metamethod may run; indirect clobber is possible. |
| 38 | `POW` | `B, C` | `A` | Arithmetic metamethod may run; indirect clobber is possible. |
| 39 | `ADDK` | `B` | `A` | Constant operand; arithmetic metamethod may run. |
| 40 | `SUBK` | `B` | `A` | Constant operand; arithmetic metamethod may run. |
| 41 | `MULK` | `B` | `A` | Constant operand; arithmetic metamethod may run. |
| 42 | `DIVK` | `B` | `A` | Constant operand; arithmetic metamethod may run. |
| 43 | `MODK` | `B` | `A` | Constant operand; arithmetic metamethod may run. |
| 44 | `POWK` | `B` | `A` | Constant operand; arithmetic metamethod may run. |
| 45 | `AND` | `B, C` (C is conditional) | `A` | C may be evaluated only when B is falsey; conservatively include both in may-read. |
| 46 | `OR` | `B, C` (C is conditional) | `A` | C may be evaluated only when B is falsey; conservatively include both in may-read. |
| 47 | `ANDK` | `B` | `A` | Constant operand. |
| 48 | `ORK` | `B` | `A` | Constant operand. |
| 49 | `CONCAT` | `R[B..C]` | `A` | Concatenation may invoke `__concat`; indirect clobber is possible. Read the full source range before defining A, including when A overlaps the range. |
| 50 | `NOT` | `B` | `A` | No user metamethod. |
| 51 | `MINUS` | `B` | `A` | Unary arithmetic may invoke `__unm`; indirect clobber is possible. |
| 52 | `LENGTH` | `B` | `A` | Length may invoke `__len`; indirect clobber is possible. |
| 53 | `NEWTABLE` | — | `A` | Creates a table in A. |
| 54 | `DUPTABLE` | — | `A` | Clones a constant table template into A. |
| 55 | `SETLIST` | `A` and source range (below) | — | Mutates table A directly; no direct register write. With C=0, consumes source values through `top` and resets top. |
| 56 | `FORNPREP` | `R[A..A+2]` | may-write `R[A..A+2]` | Numeric preparation may coerce initial, limit, and step in place. A+3 is not written by this opcode. Conditional loop-entry transfer. |
| 57 | `FORNLOOP` | `R[A..A+2]` | `A+2` | Increments the hidden numeric index at A+2 and branches. A+3 is not written by this opcode. |
| 58 | `FORGLOOP` | `R[A..A+2]` | `A+2` and may-write `R[A+3..A+2+N]` | Invokes the iterator on the generic path. Copies the first result back to A+2; outputs are written at A+3 onward. AUX low byte encodes N; AUX high bit carries the ipairs-style flag. Indirect clobber is possible if the iterator calls user code. |
| 59 | `FORGPREP_INEXT` | `R[A..A+2]` | may-write `A, A+2` | Specialized iterator setup. Built-in table fast path sets A to nil and A+2 to the iterator index; function path leaves the protocol registers unchanged. |
| 60 | `FASTCALL3` | `B`, `AUX[0] & 0xff`, `(AUX[0] >>> 8) & 0xff` | paired CALL result range | v6+. One packed AUX word supplies argument registers 2 and 3 in its low and next bytes. `C` is the skip displacement. Registry declares `auxWords: 1`; fast path skips fallback callee setup and CALL, while fallback executes them. |
| 61 | `FORGPREP_NEXT` | `R[A..A+2]` | may-write `A, A+2` | Specialized iterator setup; same register effect shape as FORGPREP_INEXT. |
| 62 | `NATIVECALL` | unknown | unknown | Runtime pseudo-instruction, not emitted by the bytecode compiler. Treat as opaque/unsupported; do not invent a register contract. |
| 63 | `GETVARARGS` | vararg storage, not local registers | fixed or dynamic range (below) | B>0 writes `R[A..A+B-2]`, nil-filling missing values. B=0 writes `R[A..A+Nvar-1]` and adjusts top. |
| 64 | `DUPCLOSURE` | Capture descriptors (see below) | `A` | Followed by the closure constant's upvalue-count capture descriptors. Only VAL and UPVAL captures are valid; REF is not valid for DUPCLOSURE. |
| 65 | `PREPVARARGS` | — | — | Frame/vararg setup only. A is the fixed parameter count and must agree with prototype metadata. |
| 66 | `LOADKX` | — | `A` | Defines A from the AUX-indexed constant. |
| 67 | `JUMPX` | — | — | Unconditional extended control transfer. |
| 68 | `FASTCALL` | paired CALL arguments `R[CALL.A+1..]` | paired CALL result range beginning at `CALL.A` | Reads argument count and result count from the following CALL. The fast path does not read the CALL function register; it skips fallback function construction and CALL. The fallback path executes them and the CALL then reads its function register and argument range. |
| 69 | `COVERAGE` | — | — | Updates embedded coverage metadata, not a VM register. |
| 70 | `CAPTURE` | depends on capture kind | — | Pseudo-instruction consumed by NEWCLOSURE/DUPCLOSURE. See capture rules below; it is not independently executable. |
| 71 | `SUBRK` | `C` | `A` | Constant B minus register C. v5+. |
| 72 | `DIVRK` | `C` | `A` | Constant B divided by register C. v5+. |
| 73 | `FASTCALL1` | `B` | paired CALL result range | One explicit register argument; result base/count come from following CALL. |
| 74 | `FASTCALL2` | `B, AUX[0]` | paired CALL result range | Two explicit register arguments; result base/count come from following CALL. |
| 75 | `FASTCALL2K` | `B` | paired CALL result range | One register argument plus a constant argument; result base/count come from following CALL. |
| 76 | `FORGPREP` | `A` | may-write `R[A..A+2]` | Generic iterator setup. Table setup and `__iter` paths can initialize A, A+1, A+2; A+1/A+2 are preserved rather than read on the function-generator path. The metamethod path can invoke user code. |
| 77 | `JUMPXEQKNIL` | `A` | — | Constant comparison; AUX carries NOT flag. |
| 78 | `JUMPXEQKB` | `A` | — | Constant comparison; AUX carries boolean and NOT flag. |
| 79 | `JUMPXEQKN` | `A` | — | Constant comparison; AUX carries constant index and NOT flag. |
| 80 | `JUMPXEQKS` | `A` | — | Constant comparison; AUX carries constant index and NOT flag. |
| 81 | `IDIV` | `B, C` | `A` | v4+. Arithmetic metamethod may run; indirect clobber is possible. |
| 82 | `IDIVK` | `B` | `A` | v4+. Constant operand; arithmetic metamethod may run. |

### FASTCALL3 packed AUX layout

`FASTCALL3` consumes exactly one AUX word. The three argument registers are `B`, the low byte of `AUX[0]`, and bits 8..15 of `AUX[0]`. It does not consume `AUX[1]`. This matches opcode 60 in `src/core/registry.ts` (`auxWords: 1`) and the upstream v6 VM handler.

## Dynamic range rules

These are not optional edge cases. A data-flow pass must represent them explicitly rather than treating the encoded zero as an empty range.

### CALL

Let `nargs = B - 1` and `nresults = C - 1`.

- If B is nonzero, reads function register A and arguments `R[A+1..A+nargs]`.
- If B is zero, reads function register A and all arguments from A+1 through the runtime top boundary.
- If C is nonzero, writes exactly `R[A..A+nresults-1]`. The VM fills missing fixed results with nil, so every slot in that fixed result range is defined.
- If C is zero, writes `R[A..A+Nret-1]` and adjusts top to the actual result boundary.
- The read and write ranges can overlap. Transfer semantics must read the pre-call values before applying the result definitions.
- Calls may mutate any currently open register-backed upvalue that the callee can reach. Without closure/escape information, this is a conservative indirect clobber of the open REF-captured register set, not of every register in the frame.

### RETURN

- B>0: reads `R[A..A+B-2]`.
- B=0: reads `R[A..top-1]`.

### GETVARARGS

- B>0: defines exactly `R[A..A+B-2]`; missing varargs are nil-filled.
- B=0: defines `R[A..A+Nvar-1]` and moves top to the end of that range.

### SETLIST

- A is the table register and is read.
- C>0: reads `R[B..B+C-2]`.
- C=0: reads `R[B..top-1]` and restores top after consuming the multret range.
- The table contents change, but the table register itself is not directly redefined.

## Closure capture and register-reuse rules

A capture descriptor has capture kind in A and source in B:

| Capture kind | Register effect | Upvalue effect | Lifetime implication |
|---|---|---|---|
| `LCT_VAL` | Reads source register B by value | Initializes child upvalue from the current value | Does not keep the parent's register cell open solely by this capture. |
| `LCT_REF` | Takes a reference to register B's storage cell; model as a captured-storage use, not a normal value copy | Creates/reuses an open upvalue pointing at B | B cannot be repurposed as an unrelated local until the open upvalue is closed. |
| `LCT_UPVAL` | No local-register read | Reads/forwards parent upvalue B into child closure | Preserves the upvalue relationship; not a local-register definition. |

- `NEWCLOSURE` is followed by one CAPTURE descriptor per upvalue in the child prototype.
- `DUPCLOSURE` is also followed by capture descriptors, with the count obtained from the closure constant's prototype metadata. Its valid capture kinds are VAL and UPVAL.
- CAPTURE descriptors are consumed as part of the preceding closure operation. The VM's standalone CAPTURE handler is unreachable.
- `CLOSEUPVALS A` closes all open upvalues whose backing register is A or higher. This is the storage-lifetime boundary that permits later register reuse; it does not itself assign a new value to those registers.
- A register's numeric index alone is not a stable variable identity across the entire function. Register reuse after a close boundary must create a new definition/lifetime region.

## Operations that may indirectly clobber captured registers

A local-register transfer function cannot assume that every opcode only affects its explicit A/B/C operands. Several operations can invoke metamethods or arbitrary Luau code. If that code can reach an open REF-captured register, it can mutate the register-backed upvalue.

At minimum, the conservative indirect-clobber set includes:

- Generic calls: `CALL`.
- Table/global access with metamethod fallback: `GETGLOBAL`, `SETGLOBAL`, `GETIMPORT`, `GETTABLE`, `SETTABLE`, `GETTABLEKS`, `SETTABLEKS`, `GETTABLEN`, `SETTABLEN`, `NAMECALL`.
- Metamethod-capable arithmetic/string/comparison operations: arithmetic opcodes, `MINUS`, `LENGTH`, `CONCAT`, and register-to-register comparison jumps.
- Generic iteration: `FORGPREP` and `FORGLOOP`.

This set is deliberately conservative. A future implementation may refine it with type facts, environment safety, builtin identity, and closure escape analysis. It must not silently omit these effects.

## Consequences for the current engine

The current `OpcodeSpec` stores opcode identity, encoding, AUX length, control-flow kind, and version gate. It does not yet store register read/write/clobber semantics. No register-level data-flow implementation should infer effects from A/B/C field names alone.

The current decoder represents `NEWCLOSURE` and `DUPCLOSURE` as one-word instructions and decodes following CAPTURE words separately. That representation is acceptable for raw disassembly, but a semantic instruction stream must bundle the capture descriptors with their owning closure instruction and prevent them from becoming independent CFG entry points or executable transfer steps.

The current CFG/data-flow solver can remain generic. A Luau-specific effect layer should be added only after this table and the descriptor/range handling are reviewed.

## Primary sources

All upstream source links below are pinned to the same Luau commit:

- [Bytecode.h: opcode definitions, operand layouts, capture kinds, and bytecode-version history](https://github.com/luau-lang/luau/blob/2e54214274668ad5630a103ddcdaf034eb29f01d/Common/include/Luau/Bytecode.h)
- [lvmexecute.cpp: VM read/write behavior for opcode handlers](https://github.com/luau-lang/luau/blob/2e54214274668ad5630a103ddcdaf034eb29f01d/VM/src/lvmexecute.cpp)
- [lvmutils.cpp: in-place numeric-for preparation](https://github.com/luau-lang/luau/blob/2e54214274668ad5630a103ddcdaf034eb29f01d/VM/src/lvmutils.cpp)
- [BytecodeBuilder.cpp: compiler-side operand and capture validation](https://github.com/luau-lang/luau/blob/2e54214274668ad5630a103ddcdaf034eb29f01d/Bytecode/src/BytecodeBuilder.cpp)
- [Engine opcode registry](https://github.com/Jp1234pot/simple-luau-engine/blob/main/src/core/registry.ts)

## Review gates before implementation

1. Confirm the table against v3-v6 source snapshots, not only current upstream master.
2. Verify every code/name/version gate against the engine registry.
3. Add a semantic bundle representation for NEWCLOSURE/DUPCLOSURE plus CAPTURE descriptors.
4. Add explicit range abstractions for CALL, RETURN, GETVARARGS, SETLIST, and FORGLOOP.
5. Define the indirect-clobber policy for open REF-captured registers.
6. Only then implement reaching definitions and live-variable analysis.
