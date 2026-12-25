/**
 * Raw capture audio (Int16LE PCM) into what a speech upload needs: mono at the
 * rate the server wants, with a WAV header. Shared by OpenAIStreamingSTT and
 * LocalServerSTT. Pure and platform-neutral.
 */

/** Mono Int16LE PCM at `targetRate`. */
export function pcm16ToMono(chunk: Buffer, inputRate: number, channels: number, targetRate: number): Buffer {
    // Safe read from unaligned memory; a stray trailing byte is ignored.
    const inputS16 = new Int16Array(Math.floor(chunk.length / 2));
    for (let i = 0; i < inputS16.length; i++) inputS16[i] = chunk.readInt16LE(i * 2);

    // Mix down multi-channel to mono first, then resample.
    let mono = inputS16;
    if (channels > 1) {
        mono = new Int16Array(Math.floor(inputS16.length / channels));
        for (let i = 0; i < mono.length; i++) {
            let sum = 0;
            for (let c = 0; c < channels; c++) sum += inputS16[i * channels + c];
            mono[i] = Math.round(sum / channels);
        }
    }
    if (inputRate === targetRate) return Buffer.from(mono.buffer);

    // Linear interpolation, as audioResampler.ts does for local Whisper.
    // The native capture delivers 16 kHz, so for OpenAI's 24 kHz socket this
    // UPSAMPLES: taking the nearest sample repeated every third one, which
    // left distortion only 10-13 dB below speech at 2-3 kHz (22-29 dB now).
    // Whole-number ratios (48 → 24 kHz, 48 → 16 kHz) land on frac 0.
    const factor = inputRate / targetRate;
    const out = new Int16Array(Math.floor(mono.length / factor));
    const last = mono.length - 1;
    for (let i = 0; i < out.length; i++) {
        const pos = i * factor;
        const k = Math.floor(pos);
        const a = mono[k];
        const b = mono[Math.min(k + 1, last)];
        out[i] = Math.round(a + (b - a) * (pos - k));
    }
    return Buffer.from(out.buffer);
}

/** Level of Int16LE PCM, reading every `step`th sample; 0 for no audio. */
export function pcm16Rms(pcm: Buffer, step = 1): number {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < pcm.length - 1; i += 2 * step) {
        const sample = pcm.readInt16LE(i);
        sum += sample * sample;
        count++;
    }
    return count === 0 ? 0 : Math.sqrt(sum / count);
}

/** `samples` (mono Int16LE at `sampleRate`) as a WAV file. */
export function wavFromPcm16(samples: Buffer, sampleRate: number): Buffer {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + samples.length, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);              // PCM
    header.writeUInt16LE(1, 22);              // mono
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28); // bytes a second
    header.writeUInt16LE(2, 32);              // bytes a sample
    header.writeUInt16LE(16, 34);             // bits a sample
    header.write('data', 36);
    header.writeUInt32LE(samples.length, 40);
    return Buffer.concat([header, samples]);
}
