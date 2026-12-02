export interface RawVMClues {
  suspectedCustomVM: boolean;
  indicators: string[];
  entropy: number;
}

const VM_OBFUSCATOR_SIGNATURES = [
  /Luraph/i,
  /MoonSec/i,
  /IronBrew/i,
  /PSU\s*Obfuscator/i,
  /Prometheus/i,
  /VM_LOOP|OPCODE_FETCH/i
];

export function computeShannonEntropy(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < bytes.length; i++) {
    counts[bytes[i]]++;
  }
  let entropy = 0;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / bytes.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function detectCustomVMInRawInput(bytes: Uint8Array): RawVMClues {
  const indicators: string[] = [];
  const entropy = computeShannonEntropy(bytes);

  if (bytes.length > 128 && entropy > 7.4) {
    indicators.push(`high-byte-entropy (${entropy.toFixed(2)} bits/byte)`);
  }

  const sampleText = new TextDecoder("utf-8", { fatal: false }).decode(
    bytes.slice(0, Math.min(bytes.length, 4096))
  );

  for (const sig of VM_OBFUSCATOR_SIGNATURES) {
    if (sig.test(sampleText)) {
      indicators.push(`obfuscator-signature (${sig.source})`);
    }
  }

  return {
    suspectedCustomVM: indicators.length > 0,
    indicators,
    entropy
  };
}
