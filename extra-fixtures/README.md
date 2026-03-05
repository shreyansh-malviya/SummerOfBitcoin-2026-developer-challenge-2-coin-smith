# Bitcoin Transaction Builder — Test Fixtures

Each fixture file is a self-contained JSON input. The `_description` and `_expect` fields are metadata for test runners and humans — they are NOT part of the transaction spec.

## Fixture Index

| File | Category | Key Expectation |
|------|----------|-----------------|
| 01_rbf_true_basic.json | RBF basic | nSequence = 0xFFFFFFFD |
| 02_rbf_false_no_locktime.json | RBF opt-out | nSequence = 0xFFFFFFFF, nLockTime = 0 |
| 03_rbf_true_multi_input.json | RBF multi-input | ALL inputs nSequence = 0xFFFFFFFD |
| 04_locktime_block_height.json | Locktime (block) | nLockTime = 850000, nSequence = 0xFFFFFFFE |
| 05_locktime_unix_timestamp.json | Locktime (unix) | nLockTime = 1700000000, nSequence = 0xFFFFFFFE |
| 06_anti_fee_sniping.json | Anti-fee-sniping | nLockTime = current_height, nSequence = 0xFFFFFFFD |
| 07_locktime_rbf_false.json | Locktime + no RBF | nSequence = 0xFFFFFFFE (locktime enabled, no RBF) |
| 08a_locktime_boundary_max_block_height.json | Boundary | 499999999 → block_height |
| 08b_locktime_boundary_min_unix_timestamp.json | Boundary | 500000000 → unix_timestamp |
| 09_rbf_true_send_all.json | Send-all + RBF | No change output, nSequence = 0xFFFFFFFD |
| 10_no_rbf_no_locktime_defaults.json | Defaults | nSequence = 0xFFFFFFFF, nLockTime = 0 |
| 11_explicit_locktime_over_current_height.json | Priority | Explicit locktime wins over anti-fee-sniping |
| 12_max_inputs_policy.json | Policy | max_inputs=2 enforced with 4 UTXOs available |
| 13_p2tr_inputs_rbf.json | Taproot + RBF | p2tr inputs also get nSequence = 0xFFFFFFFD |
| 14_high_fee_rate_dust_change.json | Dust prevention | Change < 546 sats → dropped to fee |

## nSequence Decision Table

| rbf | locktime | Result |
|-----|----------|--------|
| true | any | 0xFFFFFFFD |
| false | absent | 0xFFFFFFFF |
| false | present | 0xFFFFFFFE |
| absent | absent | 0xFFFFFFFF (default) |
| absent | present | 0xFFFFFFFE |

## nLockTime Decision Table

| Condition | nLockTime |
|-----------|-----------|
| explicit `locktime` | use that value |
| `rbf=true` + `current_height`, no explicit locktime | current_height |
| otherwise | 0 |

## Locktime Boundary
- `locktime <= 499999999` → block height
- `locktime >= 500000000` → unix timestamp
