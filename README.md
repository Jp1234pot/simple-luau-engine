# simple-luau-engine

A static Luau bytecode inspection and analysis tool. It parses supported Luau bytecode, decodes instructions, builds control-flow graphs, reports structural indicators, and emits best-effort pseudocode.

The engine does **not** execute supplied bytecode or run unknown programs.

## Current capabilities

- Binary input parsing with configurable resource limits.
- Luau bytecode versions 3 through 6 are currently accepted by the parser.
- Version-aware opcode registries and instruction decoding, including AUX words.
- Jump-target validation and disassembly.
- Basic-block control-flow graph construction and reachability analysis.
- Initial IR lifting and pseudocode emission.
- Heuristic indicators for transformed bytecode and possible custom virtual machines.
- JSON instruction samples for controlled decoder experiments.
- Browser interface for file input, analysis output, diagnostics, and text export.
- Command-line analysis of a file.

Pseudocode is an approximation, not a guarantee of source recovery. Some instructions remain represented as comments or low-level control-flow annotations. Structured reconstruction of all branches and loops, complete register/data-flow semantics, and reliable devirtualization are not yet implemented.

## Requirements

- Node.js 22 (Node.js 20+ may work, but CI currently verifies Node.js 22).
- npm.

## Install

```sh
npm ci
```

## Development

Start the browser development server:

```sh
npm run dev
```

Run the test suite:

```sh
npm test
```

Run strict TypeScript checking:

```sh
npx tsc --noEmit
```

Create the production browser build:

```sh
npm run build
```

## CLI

Analyze a bytecode file:

```sh
npm run cli -- path/to/input.luac
```

The CLI prints the detected format, confidence estimate, disassembly, pseudocode, and warnings. The confidence value is a heuristic indicator and should not be interpreted as a calibrated probability.

## JSON instruction samples

The pipeline also accepts JSON samples containing a `words` array. An optional `opcodes` array defines the sample's opcode registry.

```json
{
  "version": 6,
  "opcodes": [
    { "code": 0, "name": "NOP", "encoding": "ABC" },
    { "code": 1, "name": "RETURN", "encoding": "ABC", "controlFlow": "return" }
  ],
  "words": [0, 1]
}
```

This format is intended for decoder and analysis tests. It is not a substitute for a compiled Luau bytecode fixture.

## Architecture

```text
Input
  └─ Format detection
      ├─ Luau binary parser
      │   └─ Version-aware opcode decoder
      └─ JSON sample validation
          ↓
      Disassembly
          ↓
      Control-flow graph
          ├─ Reachability
          └─ Structural heuristics
          ↓
      IR lifting
          ↓
      Pseudocode + warnings + confidence estimate
```

Relevant source areas:

- `src/core/`: shared types, opcode registry, binary reader, and analysis pipeline.
- `src/backends/standard/`: standard Luau bytecode parser, decoder, and disassembler.
- `src/backends/transformed/`: transformed-bytecode heuristics.
- `src/backends/virtualized/`: possible custom-VM structure heuristics.
- `src/analysis/`: CFG, reachability, confidence scoring, and generic data-flow solver.
- `src/decompiler/`: intermediate representation, lifting, and pseudocode output.
- `src/ui/` and `index.html`: browser interface.
- `tests/`: parser, decoder, CFG, lifting, pipeline, security, and stress regression tests.

The generic data-flow solver is infrastructure only. Opcode-specific register read/write semantics and concrete analyses such as liveness or reaching definitions remain future work.

## Security model

Input is treated as untrusted data. Parsing is bounded by configurable limits for input size, strings, prototypes, instructions, constants, and related structures. The analysis pipeline does not evaluate or execute the input.

Resource limits are safeguards, not a proof that every malformed input is harmless. Report reproducible parser or decoder failures with the smallest input that demonstrates the issue.

## Continuous integration

GitHub Actions runs dependency installation, strict TypeScript checking, the test suite, and the production build on pushes and pull requests targeting `main`.

## Scope and limitations

This project is an evolving static-analysis tool, not a complete source decompiler. Output may contain register names, low-level jumps, or comments for instructions that are not yet lifted. Transformed-bytecode and virtual-machine detection are heuristic and may produce false positives or miss unknown transformations.

No claim of complete support for every Luau compiler version, opcode variant, or custom virtual machine is made.
