// SPDX-License-Identifier: CC0-1.0
use crate::{main, Row};

struct Witness {
    limbs: [u128; 10],
    key: [u8; 32],
    root: [u8; 32],
    threshold: u32,
    count: u8,
    rows: [Row; 16],
}

impl Witness {
    fn check(self) {
        main(
            self.limbs,
            self.key,
            self.root,
            self.threshold,
            self.count,
            self.rows,
        );
    }
}

fn hash_bytes(high: Field, low: Field) -> [u8; 32] {
    let first: [u8; 16] = high.to_be_bytes();
    let last: [u8; 16] = low.to_be_bytes();
    first.concat(last)
}

// docs/reference/vectors.json: slots 17 and 3 sign, slot 60 abstains. The two
// openings share five sibling values. Only the sibling at level four differs.
fn reference() -> Witness {
    let blank = Row {
        slot: 0,
        kind: 0,
        address: [0; 20],
        weight: 0,
        blind: [0; 32],
        siblings: [[0; 32]; 6],
    };
    let mut rows = [blank; 16];
    let mut path = [
        hash_bytes(
            0xdbc1b4c900ffe48d575b5da5c6380401,
            0x25f65db0fe3e24494b76ea986457d986,
        ),
        hash_bytes(
            0x03c9805b557ee242e098891c787858cb,
            0xc65e3e16cff1aa1664810994ae96f4da,
        ),
        hash_bytes(
            0x11567d1be1bcb194e35b1bb59f4fc4ef,
            0x8830db996961b4a436abaf9738b0120b,
        ),
        hash_bytes(
            0x9c83f9622cf1e7d6305679f6929e21f7,
            0xfd7466d2563ff7e0a923fd8b3187f510,
        ),
        hash_bytes(
            0xf41b6a766c8cbd33ed62b202606f1a40,
            0xbc9139504bf4d2222f0b09b8a2a6824e,
        ),
        hash_bytes(
            0xe271359c4bfb3d476b21fd9d5ee7a49c,
            0x1689a3edd4b941623e95294ed46a2b33,
        ),
    ];
    rows[0] = Row {
        slot: 17,
        kind: 0,
        address: [0x44; 20],
        weight: 3,
        blind: [0xa1; 32],
        siblings: path,
    };
    path[4] = hash_bytes(
        0xd4d1a181ae36e4c0217a8f30ec7aa35b,
        0x99d1033f8701c63ed7ad5445db4da2f6,
    );
    rows[1] =
        Row { slot: 3, kind: 1, address: [0x99; 20], weight: 5, blind: [0xc3; 32], siblings: path };
    Witness {
        limbs: [
            225649576883248828876845133900327430075,
            230938171004517939357394260803137919551,
            151364732226778514943730046132865825121,
            332665445343176298182066267534003225744,
            69766342899266765535693844133281474513,
            158895491448748841181792945962609543213,
            269423710498543426225725779112017841423,
            129420504507693484613457341413146386175,
            272988637807163661618386681581173428956,
            142934477120794167142349690350335362439,
        ],
        key: hash_bytes(
            0xa2023ec012b4cad4906f59f240f1391f,
            0x0a20182e5233d489b5fd6107c4c8f8fa,
        ),
        root: hash_bytes(
            0x285aec09249557faee961640fa547721,
            0x333a4da432f80090058933bed778ec4e,
        ),
        threshold: 8,
        count: 2,
        rows,
    }
}

#[test]
fn published_reference_quorum() {
    reference().check();
}

#[test(should_fail_with = "approval count")]
fn zero_count() {
    let mut w = reference();
    w.count = 0;
    w.check();
}

#[test(should_fail_with = "approval count")]
fn seventeenth_signer() {
    let mut w = reference();
    w.count = 17;
    w.check();
}

#[test(should_fail_with = "nonzero inactive row")]
fn count_cannot_omit_a_populated_row() {
    let mut w = reference();
    w.count = 1;
    w.check();
}

#[test(should_fail_with = "nonzero inactive row")]
fn inactive_blind_must_be_zero() {
    let mut w = reference();
    w.rows[15].blind[31] = 1;
    w.check();
}

#[test(should_fail_with = "nonzero inactive row")]
fn inactive_path_must_be_zero() {
    let mut w = reference();
    w.rows[2].siblings[5][31] = 1;
    w.check();
}

#[test(should_fail_with = "guardian kind")]
fn unknown_kind() {
    let mut w = reference();
    w.rows[0].kind = 2;
    w.check();
}

#[test(should_fail_with = "guardian address order")]
fn zero_address() {
    let mut w = reference();
    w.rows[0].address = [0; 20];
    w.check();
}

#[test(should_fail_with = "guardian address order")]
fn duplicate_address_across_kinds() {
    let mut w = reference();
    w.rows[1].address = w.rows[0].address;
    w.check();
}

#[test(should_fail_with = "guardian address order")]
fn reverse_order_with_valid_openings() {
    let mut w = reference();
    let first = w.rows[0];
    w.rows[0] = w.rows[1];
    w.rows[1] = first;
    w.check();
}

#[test(should_fail_with = "duplicate slot")]
fn duplicate_slot_with_distinct_addresses() {
    let mut w = reference();
    w.rows[1].slot = w.rows[0].slot;
    w.check();
}

#[test(should_fail_with = "guardian slot range")]
fn slot_must_fit_six_bits() {
    let mut w = reference();
    w.rows[0].slot += 64;
    w.check();
}

#[test(should_fail_with = "guardian weight")]
fn occupied_row_requires_positive_weight() {
    let mut w = reference();
    w.rows[0].weight = 0;
    w.check();
}

#[test(should_fail_with = "threshold")]
fn zero_threshold() {
    let mut w = reference();
    w.threshold = 0;
    w.check();
}

#[test(should_fail_with = "guardian path")]
fn claimed_weight_must_be_opened() {
    let mut w = reference();
    w.rows[1].weight += 1;
    w.check();
}

#[test(should_fail_with = "guardian path")]
fn claimed_kind_must_be_opened() {
    let mut w = reference();
    w.rows[0].kind = 1;
    w.check();
}

#[test(should_fail_with = "guardian path")]
fn claimed_blind_must_be_opened() {
    let mut w = reference();
    w.rows[0].blind[31] ^= 1;
    w.check();
}

#[test(should_fail_with = "guardian path")]
fn wrong_path_side() {
    let mut w = reference();
    w.rows[0].slot ^= 32;
    w.check();
}

#[test(should_fail_with = "guardian path")]
fn missing_path_on_second_row() {
    let mut w = reference();
    w.rows[1].siblings = [[0; 32]; 6];
    w.check();
}

#[test(should_fail_with = "guardian path")]
fn changed_sibling_on_second_row() {
    let mut w = reference();
    w.rows[1].siblings[2][31] ^= 1;
    w.check();
}

#[test(should_fail_with = "guardian path")]
fn detached_third_row_cannot_add_weight() {
    let mut w = reference();
    w.count = 3;
    w.rows[2] = Row {
        slot: 63,
        kind: 0,
        address: [0xff; 20],
        weight: 1,
        blind: [9; 32],
        siblings: w.rows[1].siblings,
    };
    w.check();
}

#[test(should_fail_with = "commitment")]
fn wrong_secret_key() {
    let mut w = reference();
    w.key[0] ^= 1;
    w.check();
}

#[test(should_fail_with = "commitment")]
fn different_scope() {
    let mut w = reference();
    w.limbs[0] ^= 1;
    w.check();
}

#[test(should_fail_with = "commitment")]
fn changed_commitment() {
    let mut w = reference();
    w.limbs[3] ^= 1;
    w.check();
}

#[test(should_fail_with = "request tag")]
fn changed_request_digest() {
    let mut w = reference();
    w.limbs[4] ^= 1;
    w.check();
}

#[test(should_fail_with = "signer digest")]
fn changed_signer_digest() {
    let mut w = reference();
    w.limbs[7] ^= 1;
    w.check();
}

#[test(should_fail_with = "request tag")]
fn changed_request_tag() {
    let mut w = reference();
    w.limbs[9] ^= 1;
    w.check();
}
