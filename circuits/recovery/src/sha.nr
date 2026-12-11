// FIPS 180-4 SHA-256. The standard library exposes the constrained compression primitive.
use crate::Row;
use std::hash::sha256_compression;

global IV: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

fn compress(block: [u8; 64], state: [u32; 8]) -> [u32; 8] {
    let mut words = [0; 16];
    for i in 0..16 {
        let mut word: Field = 0;
        for j in 0..4 {
            word = word * 256 + block[4 * i + j] as Field;
        }
        words[i] = word as u32;
    }
    sha256_compression(words, state)
}

fn bytes(state: [u32; 8]) -> [u8; 32] {
    let mut output = [0; 32];
    for i in 0..8 {
        let word: [u8; 4] = (state[i] as Field).to_be_bytes();
        for j in 0..4 {
            output[i * 4 + j] = word[j];
        }
    }
    output
}

pub fn hash<let N: u32>(message: [u8; N]) -> [u8; 32] {
    let blocks = (N + 72) / 64;
    let bit_length: [u8; 8] = ((N as Field) * 8).to_be_bytes();
    let mut state = IV;
    for i in 0..blocks {
        let mut block = [0; 64];
        for j in 0..64 {
            let pos = 64 * i + j;
            if pos < N {
                block[j] = message[pos];
            } else if pos == N {
                block[j] = 0x80;
            } else if pos >= blocks * 64 - 8 {
                block[j] = bit_length[j - 56];
            }
        }
        state = compress(block, state);
    }
    bytes(state)
}

// S hashes exactly 2 + 21 * count bytes. Six blocks suffice even for all 16 signers.
pub fn signer_hash(count: u8, rows: [Row; 16]) -> [u8; 32] {
    assert((count >= 1) & (count <= 16));
    let length = 2 + 21 * (count as u32);
    let blocks = (length + 72) / 64;
    let mut padded: [u8; 384] = [0; 384];
    padded[0] = 5;
    padded[1] = count;
    for i in 0..16 {
        let active = i < count as u32;
        let pos = 2 + 21 * i;
        padded[pos] = if active { rows[i].kind } else { 0 };
        for j in 0..20 {
            padded[pos + 1 + j] = if active { rows[i].address[j] } else { 0 };
        }
    }
    padded[length] = 0x80;
    // The bit length is at most 2704, so its leading six big-endian bytes are zero.
    let bit_length = length * 8;
    padded[64 * blocks - 2] = (bit_length >> 8) as u8;
    padded[64 * blocks - 1] = bit_length as u8;

    let mut state = IV;
    let mut result = IV;
    for i in 0..6 {
        let mut block = [0; 64];
        for j in 0..64 {
            block[j] = padded[64 * i + j];
        }
        state = compress(block, state);
        if i + 1 == blocks {
            result = state;
        }
    }
    bytes(result)
}
