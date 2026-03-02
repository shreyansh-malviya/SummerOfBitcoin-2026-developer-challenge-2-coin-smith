"""
Coin Smith — Unit Tests
========================
Run with:   .venv/bin/python3 -m pytest tests/ -v
"""

import base64
import json
import math
import os
import subprocess

import pytest

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
FIXTURES_DIR = os.path.join(REPO_ROOT, "fixtures")
OUT_DIR = os.path.join(REPO_ROOT, "out")

# All fixtures in the fixtures/ directory
ALL_FIXTURES = sorted([
    f for f in os.listdir(FIXTURES_DIR) if f.endswith(".json")
])

# Fixtures where a change output IS expected (no send-all payment)
CHANGE_FIXTURES = [
    "basic_change_p2wpkh.json",
    "multi_payment_change.json",
    "many_payments.json",
    "multi_input_required.json",
    "large_utxo_pool.json",
    "mixed_input_types.json",
    "p2pkh_input_basic.json",
    "p2sh_p2wpkh_input.json",
    "prefer_taproot_input.json",
    "rbf_basic.json",
    "rbf_false_explicit.json",
    "rbf_multi_input.json",
    "rbf_with_locktime.json",
    "locktime_block_height.json",
    "locktime_no_rbf.json",
    "locktime_unix_timestamp.json",
    "locktime_boundary_block.json",
    "locktime_boundary_timestamp.json",
    "anti_fee_sniping.json",
    "large_mixed_script_types.json",
    "many_inputs_many_outputs.json",
]

# Fixtures expected to produce SEND_ALL (no change output)
NO_CHANGE_FIXTURES = [
    "send_all_dust_change.json",
    "rbf_send_all.json",
    "small_utxos_consolidation.json",
]

# ---------------------------------------------------------------------------
# Helper utilities
# ---------------------------------------------------------------------------

_cache: dict = {}

def run_fixture(fixture_name: str) -> dict:
    """Run cli.sh against a fixture and return the parsed JSON report (cached)."""
    if fixture_name in _cache:
        return _cache[fixture_name]

    fixture_path = os.path.join(FIXTURES_DIR, fixture_name)
    result = subprocess.run(
        ["bash", "cli.sh", fixture_path],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
    )
    out_path = os.path.join(OUT_DIR, fixture_name)
    assert os.path.exists(out_path), (
        f"Output file not created for {fixture_name}\n"
        f"stderr: {result.stderr}\nstdout: {result.stdout}"
    )
    with open(out_path) as f:
        data = json.load(f)
    _cache[fixture_name] = data
    return data


def load_input(fixture_name: str) -> dict:
    with open(os.path.join(FIXTURES_DIR, fixture_name)) as f:
        return json.load(f)


def has_warning(report: dict, code: str) -> bool:
    return any(w.get("code") == code for w in report.get("warnings", []))


# ---------------------------------------------------------------------------
# 1. Structure — every fixture must produce a valid report
# ---------------------------------------------------------------------------

class TestStructure:
    """Core shape of the output must be correct for all fixtures."""

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_ok_is_true(self, fixture):
        r = run_fixture(fixture)
        assert r["ok"] is True, f"ok=False for {fixture}"

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_required_fields(self, fixture):
        r = run_fixture(fixture)
        required = [
            "ok", "network", "strategy", "selected_inputs", "outputs",
            "change_index", "fee_sats", "fee_rate_sat_vb", "vbytes",
            "rbf_signaling", "locktime", "locktime_type", "psbt_base64",
            "warnings",
        ]
        for field in required:
            assert field in r, f"Missing field '{field}' in {fixture}"

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_strategy_is_string(self, fixture):
        r = run_fixture(fixture)
        assert isinstance(r["strategy"], str) and len(r["strategy"]) > 0

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_warnings_is_list(self, fixture):
        r = run_fixture(fixture)
        assert isinstance(r["warnings"], list)

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_network_matches_fixture(self, fixture):
        inp = load_input(fixture)
        r = run_fixture(fixture)
        assert r["network"] == inp["network"]


# ---------------------------------------------------------------------------
# 2. Balance equation — must hold for every fixture
# ---------------------------------------------------------------------------

class TestBalance:

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_inputs_equal_outputs_plus_fee(self, fixture):
        r = run_fixture(fixture)
        total_in  = sum(i["value_sats"] for i in r["selected_inputs"])
        total_out = sum(o["value_sats"] for o in r["outputs"])
        assert total_in == total_out + r["fee_sats"], (
            f"{fixture}: {total_in} != {total_out} + {r['fee_sats']}"
        )

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_fee_is_positive(self, fixture):
        r = run_fixture(fixture)
        assert r["fee_sats"] > 0, f"{fixture}: fee_sats must be > 0"

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_vbytes_is_positive(self, fixture):
        r = run_fixture(fixture)
        assert r["vbytes"] > 0, f"{fixture}: vbytes must be > 0"


# ---------------------------------------------------------------------------
# 3. Fee correctness — across all fixtures
# ---------------------------------------------------------------------------

class TestFee:

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_fee_rate_accuracy(self, fixture):
        """fee_rate_sat_vb must equal fee_sats/vbytes within ±0.01."""
        r = run_fixture(fixture)
        computed = r["fee_sats"] / r["vbytes"]
        assert abs(r["fee_rate_sat_vb"] - computed) <= 0.01, (
            f"{fixture}: reported {r['fee_rate_sat_vb']:.4f}, computed {computed:.4f}"
        )

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_fee_meets_target_rate(self, fixture):
        """Actual fee must be >= ceil(vbytes * target_fee_rate)."""
        inp = load_input(fixture)
        r = run_fixture(fixture)
        min_fee = math.ceil(r["vbytes"] * inp["fee_rate_sat_vb"])
        assert r["fee_sats"] >= min_fee, (
            f"{fixture}: fee {r['fee_sats']} < required {min_fee}"
        )

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_high_fee_warning_consistent(self, fixture):
        """HIGH_FEE warning must fire iff fee_sats>1M or fee_rate>200."""
        r = run_fixture(fixture)
        should_warn = r["fee_sats"] > 1_000_000 or r["fee_rate_sat_vb"] > 200
        warned = has_warning(r, "HIGH_FEE")
        if should_warn:
            assert warned, f"{fixture}: HIGH_FEE warning missing"
        else:
            assert not warned, f"{fixture}: spurious HIGH_FEE warning"


# ---------------------------------------------------------------------------
# 4. Change & dust — all fixtures
# ---------------------------------------------------------------------------

class TestChangeDust:

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_no_dust_outputs(self, fixture):
        """No output should have value_sats < 546."""
        r = run_fixture(fixture)
        for out in r["outputs"]:
            assert out["value_sats"] >= 546, (
                f"{fixture}: dust output {out['value_sats']} sats"
            )

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_at_most_one_change_output(self, fixture):
        r = run_fixture(fixture)
        change_outs = [o for o in r["outputs"] if o.get("is_change")]
        assert len(change_outs) <= 1, (
            f"{fixture}: {len(change_outs)} change outputs found"
        )

    @pytest.mark.parametrize("fixture", CHANGE_FIXTURES)
    def test_change_index_not_null_when_change_exists(self, fixture):
        r = run_fixture(fixture)
        if any(o.get("is_change") for o in r["outputs"]):
            assert r["change_index"] is not None, (
                f"{fixture}: change output present but change_index is null"
            )

    @pytest.mark.parametrize("fixture", NO_CHANGE_FIXTURES)
    def test_change_index_null_when_no_change(self, fixture):
        r = run_fixture(fixture)
        change_outs = [o for o in r["outputs"] if o.get("is_change")]
        if not change_outs:
            assert r["change_index"] is None, (
                f"{fixture}: no change output but change_index={r['change_index']}"
            )

    @pytest.mark.parametrize("fixture", NO_CHANGE_FIXTURES)
    def test_send_all_warning_fires(self, fixture):
        r = run_fixture(fixture)
        assert has_warning(r, "SEND_ALL"), (
            f"{fixture}: SEND_ALL warning missing"
        )

    @pytest.mark.parametrize("fixture", CHANGE_FIXTURES)
    def test_no_spurious_send_all(self, fixture):
        r = run_fixture(fixture)
        # Only flag if change output actually exists
        if any(o.get("is_change") for o in r["outputs"]):
            assert not has_warning(r, "SEND_ALL"), (
                f"{fixture}: spurious SEND_ALL warning when change exists"
            )


# ---------------------------------------------------------------------------
# 5. PSBT — all fixtures
# ---------------------------------------------------------------------------

class TestPSBT:

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_psbt_decodes(self, fixture):
        r = run_fixture(fixture)
        raw = base64.b64decode(r["psbt_base64"])
        assert len(raw) > 0, f"{fixture}: empty PSBT"

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_psbt_magic_bytes(self, fixture):
        r = run_fixture(fixture)
        raw = base64.b64decode(r["psbt_base64"])
        assert raw[:5] == b"psbt\xff", (
            f"{fixture}: bad PSBT magic {raw[:5]!r}"
        )

    def test_psbt_unique_per_fixture(self):
        """Two different fixtures must produce different PSBTs."""
        r1 = run_fixture("basic_change_p2wpkh.json")
        r2 = run_fixture("multi_payment_change.json")
        assert r1["psbt_base64"] != r2["psbt_base64"]


# ---------------------------------------------------------------------------
# 6. RBF — specific fixtures
# ---------------------------------------------------------------------------

class TestRBF:

    @pytest.mark.parametrize("fixture", [
        "rbf_basic.json", "rbf_multi_input.json",
        "rbf_send_all.json", "rbf_with_locktime.json",
        "anti_fee_sniping.json",
    ])
    def test_rbf_true_sets_signaling(self, fixture):
        r = run_fixture(fixture)
        assert r["rbf_signaling"] is True, f"{fixture}: rbf_signaling should be True"
        assert has_warning(r, "RBF_SIGNALING"), f"{fixture}: RBF_SIGNALING warning missing"

    @pytest.mark.parametrize("fixture", [
        "rbf_false_explicit.json",
        "basic_change_p2wpkh.json",
        "locktime_no_rbf.json",
    ])
    def test_rbf_false_no_signaling(self, fixture):
        r = run_fixture(fixture)
        assert r["rbf_signaling"] is False, f"{fixture}: rbf_signaling should be False"
        assert not has_warning(r, "RBF_SIGNALING"), f"{fixture}: spurious RBF_SIGNALING"

    def test_rbf_send_all_has_both_warnings(self):
        r = run_fixture("rbf_send_all.json")
        assert has_warning(r, "RBF_SIGNALING")
        assert has_warning(r, "SEND_ALL")


# ---------------------------------------------------------------------------
# 7. Locktime — specific fixtures
# ---------------------------------------------------------------------------

class TestLocktime:

    def test_no_locktime_defaults_to_zero(self):
        r = run_fixture("basic_change_p2wpkh.json")
        assert r["locktime"] == 0
        assert r["locktime_type"] == "none"

    def test_locktime_block_height_type(self):
        r = run_fixture("locktime_block_height.json")
        assert r["locktime_type"] == "block_height"
        assert 0 < r["locktime"] < 500_000_000

    def test_locktime_unix_timestamp_type(self):
        r = run_fixture("locktime_unix_timestamp.json")
        assert r["locktime_type"] == "unix_timestamp"
        assert r["locktime"] >= 500_000_000

    def test_locktime_boundary_block(self):
        """499_999_999 must be classified as block_height."""
        r = run_fixture("locktime_boundary_block.json")
        assert r["locktime_type"] == "block_height"

    def test_locktime_boundary_timestamp(self):
        """500_000_000 must be classified as unix_timestamp."""
        r = run_fixture("locktime_boundary_timestamp.json")
        assert r["locktime_type"] == "unix_timestamp"

    def test_anti_fee_sniping_locktime_equals_current_height(self):
        """rbf=true + current_height, no explicit locktime → locktime=current_height."""
        inp = load_input("anti_fee_sniping.json")
        r = run_fixture("anti_fee_sniping.json")
        if inp.get("rbf") and not inp.get("locktime") and inp.get("current_height"):
            assert r["locktime"] == inp["current_height"], (
                f"Expected locktime={inp['current_height']}, got {r['locktime']}"
            )

    def test_locktime_no_rbf_sequence(self):
        """locktime present, rbf absent → rbf_signaling must be False."""
        r = run_fixture("locktime_no_rbf.json")
        assert r["rbf_signaling"] is False
        assert r["locktime"] > 0

    def test_rbf_with_locktime(self):
        """Explicit locktime overrides anti-fee-sniping current_height."""
        inp = load_input("rbf_with_locktime.json")
        r = run_fixture("rbf_with_locktime.json")
        assert r["locktime"] == inp["locktime"]

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_locktime_type_consistent_with_value(self, fixture):
        """locktime_type classification must match the actual locktime value."""
        r = run_fixture(fixture)
        lt = r["locktime"]
        lt_type = r["locktime_type"]
        if lt == 0:
            assert lt_type == "none", f"{fixture}"
        elif lt < 500_000_000:
            assert lt_type == "block_height", f"{fixture}: locktime={lt}"
        else:
            assert lt_type == "unix_timestamp", f"{fixture}: locktime={lt}"


# ---------------------------------------------------------------------------
# 8. Input validity — all fixtures
# ---------------------------------------------------------------------------

class TestInputValidity:

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_inputs_are_subset_of_utxos(self, fixture):
        inp = load_input(fixture)
        utxo_keys = {(u["txid"], u["vout"]) for u in inp["utxos"]}
        r = run_fixture(fixture)
        for sel in r["selected_inputs"]:
            key = (sel["txid"], sel["vout"])
            assert key in utxo_keys, (
                f"{fixture}: selected input {key} not in fixture UTXOs"
            )

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_no_duplicate_inputs(self, fixture):
        r = run_fixture(fixture)
        seen = set()
        for sel in r["selected_inputs"]:
            key = (sel["txid"], sel["vout"])
            assert key not in seen, f"{fixture}: duplicate input {key}"
            seen.add(key)

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_at_least_one_input_selected(self, fixture):
        r = run_fixture(fixture)
        assert len(r["selected_inputs"]) >= 1, f"{fixture}: no inputs selected"

    @pytest.mark.parametrize("fixture", ALL_FIXTURES)
    def test_max_inputs_policy_enforced(self, fixture):
        inp = load_input(fixture)
        max_inputs = inp.get("policy", {}).get("max_inputs")
        if max_inputs is not None:
            r = run_fixture(fixture)
            assert len(r["selected_inputs"]) <= max_inputs, (
                f"{fixture}: {len(r['selected_inputs'])} inputs > max_inputs={max_inputs}"
            )
