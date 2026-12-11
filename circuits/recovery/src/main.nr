mod sha;
mod tests;
mod quorum_tests;

type Digest = [u8; 32];

#[derive(Eq)]
pub struct Row {
    slot: u8,
    kind: u8,
    address: [u8; 20],
    weight: u16,
    blind: Digest,
    siblings: [Digest; 6],
}

fn leaf(row: Row) -> Digest {
    let weight: [u8; 2] = (row.weight as Field).to_be_bytes();
    sha::hash(
        [0x01, row.kind].concat(row.address).concat(weight).concat(row.blind),
    )
}

fn parent(left: Digest, right: Digest) -> Digest {
    sha::hash([0x03].concat(left).concat(right))
}

fn root_of(row: Row) -> Digest {
    let mut node = leaf(row);
    for level in 0..6 {
        let right_child = ((row.slot >> (level as u8)) & 1) == 1;
        let sibling = row.siblings[level];
        let left = if right_child { sibling } else { node };
        let right = if right_child { node } else { sibling };
        node = parent(left, right);
    }
    node
}

fn commitment(scope: Digest, key: Digest, root: Digest, threshold: u32) -> Digest {
    let weight: [u8; 4] = (threshold as Field).to_be_bytes();
    sha::hash([0x04].concat(scope).concat(key).concat(root).concat(weight))
}

fn request_tag(
    scope: Digest,
    key: Digest,
    root: Digest,
    digest: Digest,
    signers: Digest,
) -> Digest {
    sha::hash(
        [0x06].concat(scope).concat(key).concat(root).concat(digest).concat(signers),
    )
}

fn join_limbs(high: u128, low: u128) -> Digest {
    let first: [u8; 16] = (high as Field).to_be_bytes();
    let last: [u8; 16] = (low as Field).to_be_bytes();
    first.concat(last)
}

fn main(
    limbs: pub [u128; 10],
    key: Digest,
    root: Digest,
    threshold: u32,
    count: u8,
    rows: [Row; 16],
) {
    assert((count >= 1) & (count <= 16), "approval count");
    let mut total: u32 = 0;
    let mut previous_address: Field = 0;
    for i in 0..16 {
        let row = rows[i];
        if i < count as u32 {
            assert(row.kind <= 1, "guardian kind");
            let address = Field::from_be_bytes(row.address);
            // A 20-byte address always fits in the field. Starting at zero also excludes the zero address.
            assert(previous_address.lt(address), "guardian address order");
            previous_address = address;
            assert(row.weight > 0, "guardian weight");
            assert(row.slot < 64, "guardian slot range");
            for earlier in 0..i {
                assert(rows[earlier].slot != row.slot, "duplicate slot");
            }
        } else {
            assert(row == std::mem::zeroed(), "nonzero inactive row");
        }
        // Each uint16 weight belongs either to the active prefix or to a constrained zero row.
        total += row.weight as u32;
    }
    (total as Field).assert_max_bit_size::<20>();
    assert((threshold > 0) & (threshold <= total), "threshold");

    for i in 0..16 {
        let candidate = root_of(rows[i]);
        assert((i >= count as u32) | (candidate == root), "guardian path");
    }

    let scope = join_limbs(limbs[0], limbs[1]);
    let digest = join_limbs(limbs[4], limbs[5]);
    let signers = sha::signer_hash(count, rows);
    assert(commitment(scope, key, root, threshold) == join_limbs(limbs[2], limbs[3]), "commitment");
    assert(signers == join_limbs(limbs[6], limbs[7]), "signer digest");
    assert(
        request_tag(scope, key, root, digest, signers) == join_limbs(limbs[8], limbs[9]),
        "request tag",
    );
}
