use crate::{Digest, join_limbs, leaf, main, parent, Row, sha};

// Python hashlib.sha256(0x05 || count || (kind || address)[:count])
// for addresses 1..16, alternating kinds 0 and 1. Each pair is big-endian.
global SIGNER_HASHES: [[u128; 2]; 16] = [
    [0x03bbf9db4f698667b49a6fe90e425aa1, 0x8e01a29b7d9edba34d11b1384e9f2173],
    [0x3caaa68cd6409f748a6af18ac1c705bd, 0x194d255147c9950c5215bed41e95731a],
    [0xb364bf04e0db9de8ce7ce0e5e352a62a, 0x096ddfa1ae85ce2ea3d5ae639b70dede],
    [0xc441fe3923b637d7d601250ca6e4931a, 0x0ba1f02807f7d9700c3f21ffcd34ab8d],
    [0x7354eef84f0ac1ea1879f24865b33948, 0xd477cbb7ab18f1bcc89c6243464c4544],
    [0xcdef8d9712b65aead8a2d04620706290, 0x8f874464492b62f26dc8d63492df95e1],
    [0xc315f9fd6d73cb52444707a875a9f458, 0x45ee7385ec814c63c79e6442c9b3257e],
    [0xe84d54e0af95778afbe54ec513d11ebf, 0x249da87eb8a61583715e2c7f9a316e32],
    [0xc47c9210b82f07c9208ffe2e8d14c1d2, 0xe489de4dec1a501e950a394ced3a4557],
    [0x7f844fa917b4acbdb8414d17b878eec9, 0x980dc0e5b321916decfd115ea81a0f3f],
    [0x7cb4ab886216e74fdfdcacea27f5c68b, 0xe5fd6462e07fa8e1c4bf310bf15fc788],
    [0x4c07c138cbd76653ccf91869791b2032, 0x8f77cd121ca17a100a49c2024248ebd8],
    [0x580cf40bffa16a9efdf1ba587808bde2, 0xcfc390d2e3a4f3f8f7d68286801198e3],
    [0x587715fe26eb50875fee92021782a5dc, 0x0382634f8c212259342479c16f757d19],
    [0x859d98c58f9d990fd81638f5e479085a, 0xc1eb40ed37887a36b4eae306370a1c98],
    [0x729a1b535f98805c23b2dba869c5305a, 0xfca7e27c44cd5ec44d91efea01e35406],
];

fn test_row(index: u32) -> Row {
    let id = (index + 1) as u8;
    let mut address = [0; 20];
    address[19] = id;
    Row {
        slot: 63 - index as u8,
        kind: (index % 2) as u8,
        address,
        weight: 65535,
        blind: [id; 32],
        siblings: [[0; 32]; 6],
    }
}

#[test]
fn signer_digest_matches_sha256_at_every_prefix_length() {
    let mut rows = [test_row(0); 16];
    for i in 0..16 {
        rows[i] = test_row(i);
    }
    for i in 0..16 {
        let expected = SIGNER_HASHES[i];
        assert_eq(sha::signer_hash((i + 1) as u8, rows), join_limbs(expected[0], expected[1]));
    }
}

// Slots 48..63 contain maximum-weight guardians, sorted by address in the
// opposite order to their slots. All other leaves use SHA-256(0x02).
fn open_quorum(count: u8) -> (Digest, [Row; 16]) {
    let empty = join_limbs(
        0xdbc1b4c900ffe48d575b5da5c6380401,
        0x25f65db0fe3e24494b76ea986457d986,
    );
    let mut tree = [empty; 128]; // 1-indexed, leaves begin at position 64.
    for i in 0..16 {
        let row = test_row(i);
        tree[64 + row.slot as u32] = leaf(row);
    }
    for i in 1..64 {
        let node = 64 - i;
        tree[node] = parent(tree[2 * node], tree[2 * node + 1]);
    }
    let mut rows: [Row; 16] = std::mem::zeroed();
    for i in 0..16 {
        if i < count as u32 {
            let mut row = test_row(i);
            let mut node = 64 + row.slot as u32;
            for level in 0..6 {
                row.siblings[level] = tree[node ^ 1];
                node >>= 1;
            }
            rows[i] = row;
        }
    }
    (tree[1], rows)
}

// C and T below are Python hashlib SHA-256 vectors for scope = 0x11*32,
// K = 0x22*32, D = 0x33*32 and the tree above.
fn check_quorum(count: u8, threshold: u32, c: [u128; 2], t: [u128; 2]) {
    let (root, rows) = open_quorum(count);
    assert_eq(
        root,
        join_limbs(
            0x717be62517c55a5e14d9ea71b161cc01,
            0x44f0665b6a2eabdaca0e3b6b83485ad2,
        ),
    );
    let s = SIGNER_HASHES[(count - 1) as u32];
    let scope = 0x11111111111111111111111111111111;
    let digest = 0x33333333333333333333333333333333;
    main(
        [scope, scope, c[0], c[1], digest, digest, s[0], s[1], t[0], t[1]],
        [0x22; 32],
        root,
        threshold,
        count,
        rows,
    );
}

#[test]
fn one_approver_at_exact_threshold() {
    check_quorum(
        1,
        65535,
        [0x3e324098d17c31be22e6b3e399251c83, 0x8960ff707dd8d194870260218b47e042],
        [0x6048161874ca0f6f2cdfb3fec3c7c260, 0xe719e98055ba59dc4cba9a7ece4e17da],
    );
}

#[test]
fn largest_quorum_reaches_maximum_total_weight() {
    check_quorum(
        16,
        16 * 65535,
        [0x583fb4b97316a6680e59b74bd012fa17, 0xb07c4c8bb395f017e66e857cf19e354b],
        [0x2d5d8d07c3939859727afcecf05ca0aa, 0xdf8ac02f0f2871a339967f11dd629fbe],
    );
}

#[test(should_fail_with = "threshold")]
fn fifteen_maximum_weights_short_by_one() {
    check_quorum(
        15,
        15 * 65535 + 1,
        [0x9aad9d24eb81e4ce3f1f984a1453dc70, 0xe7ddeb8bc0170fd8370ada462b136ee8],
        [0x5804fdeb6936a9093ed73dc1a62a3ca1, 0x5fb5c27ddf9a7a5dc6ea2af816568ce6],
    );
}
