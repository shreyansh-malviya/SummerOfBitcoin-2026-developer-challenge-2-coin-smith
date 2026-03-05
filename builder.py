import sys
import json
import base64
from math import ceil

def error_exit(code, message, output_path):
    output = {
        "ok": False,
        "error": {
            "code": code,
            "message": message
        }
    }
    with open(output_path, "w") as f:
        json.dump(output, f, indent=2)
    sys.exit(1)

def get_script_type_size(script_type):
    if script_type == 'p2wpkh':
        return 68, 31 
    elif script_type == 'p2pkh':
        return 148, 34
    elif script_type == 'p2sh':
        return 91, 32
    elif script_type == 'p2wsh':
        return 105, 43
    elif script_type == 'p2tr':
        return 58, 43
    return 148, 34 

def estimate_vbytes(inputs, outputs_count, change_type=None):
    size = 10.5
    for inp in inputs:
        in_size, out_size = get_script_type_size(inp.get("script_type", "p2wpkh"))
        size += in_size
    size += (outputs_count * 31)
    if change_type:
        _, change_out_size = get_script_type_size(change_type)
        size += change_out_size
    return ceil(size)

def solve_bnb(utxos, target_value, tx_outputs_count, fee_rate, change_template, change_type):
    valid_utxos = []
    for u in utxos:
        in_size, _ = get_script_type_size(u.get("script_type", "p2wpkh"))
        eff_val = u["value_sats"] - (in_size * fee_rate)
        if eff_val > 0:
            valid_utxos.append((u, in_size, eff_val))
            
    valid_utxos.sort(key=lambda x: x[2], reverse=True)
    
    base_vbytes = 10.5 + (tx_outputs_count * 31)
    if change_type:
        _, change_out_size = get_script_type_size(change_type)
    else:
        change_out_size = 0
        
    suffix_eff = [0] * len(valid_utxos)
    curr_sum = 0
    for i in range(len(valid_utxos)-1, -1, -1):
        curr_sum += valid_utxos[i][2]
        suffix_eff[i] = curr_sum

    target_eff = target_value + base_vbytes * fee_rate
    max_tries = 100000
    
    stack = [(0, 0, base_vbytes, 0, [])]
    tries = 0
    
    while stack:
        if tries >= max_tries:
            return None
            
        idx, curr_val, curr_vbytes, curr_eff, sel = stack.pop()
        
        req_fee_no = ceil(ceil(curr_vbytes) * fee_rate)
        if curr_val >= target_value + req_fee_no:
            if change_template:
                req_fee_with = ceil(ceil(curr_vbytes + change_out_size) * fee_rate)
                excess = curr_val - target_value - req_fee_with
            else:
                excess = curr_val - target_value - req_fee_no
                
            if excess < 546:
                return sel
            else:
                continue # Overshot
                
        if idx >= len(valid_utxos):
            continue
            
        if curr_eff + suffix_eff[idx] < target_eff - 1:
            continue
            
        tries += 1
        
        # Add Exclude branch
        # Skip identical UTXOs to prevent combination explosions
        next_idx_exclude = idx + 1
        u, in_size, eff_val = valid_utxos[idx]
        while next_idx_exclude < len(valid_utxos) and valid_utxos[next_idx_exclude][2] == eff_val and valid_utxos[next_idx_exclude][1] == in_size:
            next_idx_exclude += 1
        stack.append((next_idx_exclude, curr_val, curr_vbytes, curr_eff, sel))
        
        # Add Include branch (processed first because LIFO)
        stack.append((idx + 1, curr_val + u["value_sats"], curr_vbytes + in_size, curr_eff + eff_val, sel + [u]))
        
    return None

def main():
    if len(sys.argv) < 3:
        sys.exit(1)

    fixture_path = sys.argv[1]
    output_path = sys.argv[2]

    try:
        with open(fixture_path, "r") as f:
            fixture = json.load(f)
    except Exception as e:
        error_exit("INVALID_FIXTURE", "Failed to parse fixture JSON", output_path)

    network = fixture.get("network", "mainnet")
    
    if not fixture.get("utxos"):
        error_exit("INVALID_FIXTURE", "No UTXOs provided", output_path)
        
    payments = fixture.get("payments", [])
    # If there are no payments, it's a consolidation transaction (sweeping UTXOs to a change address)
        
    fee_rate = fixture.get("fee_rate_sat_vb", 0)
    if fee_rate <= 0:
        error_exit("INVALID_FIXTURE", "Invalid fee rate", output_path)

    # Greedy Coin Selection
    utxos = sorted(fixture["utxos"], key=lambda x: x["value_sats"], reverse=True)
    payments = fixture["payments"]
    change_template = fixture.get("change")
    change_type = change_template.get("script_type", "p2wpkh") if change_template else None
    
    # Determine if any payment has a null value indicating a send_all scenario
    send_all_payment_idx = next((i for i, p in enumerate(payments) if p.get("value_sats") is None), None)

    if send_all_payment_idx is not None:
        # In a send_all scenario we must select ALL UTXOs, or enough up to max policy
        target_value = 0 # It will be calculated at the end
    else:
        target_value = sum(p["value_sats"] for p in payments)
    
    selected_utxos = []
    current_value = 0
    tx_outputs_count = len(payments)
    
    has_change = False
    expected_change = 0
    actual_fee = 0
    final_vbytes = 0
    dropped_dust = 0
    
    requested_strategy = fixture.get("strategy", "auto").lower()
    
    bnb_match = None
    applied_strategy = "greedy"
    
    if send_all_payment_idx is None and requested_strategy in ["auto", "bnb"]:
        try:
            bnb_match = solve_bnb(fixture["utxos"], target_value, tx_outputs_count, fee_rate, change_template, change_type)
        except Exception:
            pass
            
    if requested_strategy == "bnb" and bnb_match is None:
        error_exit("NO_EXACT_MATCH", "Branch & Bound could not find an exact match to avoid change.", output_path)
            
    # Always evaluate fallback strategies so we can rank them against BnB
    if True:
        # Generate utxo lists based on strategy
        fallback_strategies = {}
        
        # 1. Greedy (Largest First)
        utxos_greedy = sorted(utxos, key=lambda x: x["value_sats"], reverse=True)
        fallback_strategies["greedy"] = utxos_greedy
        
        # 2. Smallest First (Good for Consolidation or picking up dust when target is low)
        utxos_smallest = sorted(utxos, key=lambda x: x["value_sats"])
        fallback_strategies["smallest_first"] = utxos_smallest
        
        # 3. Blackjack (Randomized/Shuffled - attempt dynamic iterations to find a better fit)
        import random
        iterations = min(max(len(utxos) * 10, 50), 1000)
        for i in range(iterations):
             shuffled = list(utxos)
             random.shuffle(shuffled)
             fallback_strategies[f"blackjack_{i}"] = shuffled

        # If UI requested a specific fallback, only run that one
        if requested_strategy in ["greedy", "smallest_first"]:
            strats_to_try = { requested_strategy: fallback_strategies[requested_strategy] }
        elif requested_strategy == "blackjack":
            strats_to_try = {k: v for k, v in fallback_strategies.items() if k.startswith("blackjack")}
        else:
            # Auto mode tries them all to find the lowest cost
            strats_to_try = fallback_strategies

        best_cost = float('inf')
        best_plan = None
        
        for strat_name, strat_utxos in strats_to_try.items():
            curr_sel = []
            curr_val = 0
            curr_has_change = False
            curr_expected_change = 0
            curr_actual_fee = 0
            curr_final_vbytes = 0
            curr_dropped_dust = 0
            valid_plan = False
            
            for utxo in strat_utxos:
                if utxo["value_sats"] <= 0:
                    continue
                
                curr_sel.append(utxo)
                curr_val += utxo["value_sats"]
                
                est_no_change = estimate_vbytes(curr_sel, tx_outputs_count, None)
                req_no_change = ceil(est_no_change * fee_rate)
                
                if send_all_payment_idx is not None:
                    continue # Try to consume all inputs for send_all usually, but we break out below for strict policy

                if curr_val >= target_value + req_no_change:
                    est_with_change = estimate_vbytes(curr_sel, tx_outputs_count, change_type)
                    req_with_change = ceil(est_with_change * fee_rate)
                    
                    potential_change = curr_val - target_value - req_with_change
                    
                    if change_template and potential_change >= 546:
                        curr_has_change = True
                        curr_expected_change = potential_change
                        curr_actual_fee = req_with_change
                        curr_final_vbytes = est_with_change
                        curr_dropped_dust = 0
                        valid_plan = True
                        break
                    elif curr_val >= target_value + req_no_change:
                        curr_has_change = False
                        curr_expected_change = 0
                        curr_actual_fee = curr_val - target_value
                        curr_final_vbytes = est_no_change
                        curr_dropped_dust = potential_change if change_template else 0
                        valid_plan = True
                        break
            
            # For send all we consume until max_inputs is hit or all valid txs are consumed
            if send_all_payment_idx is not None:
                max_inputs = fixture.get("policy", {}).get("max_inputs", 10000)
                if len(curr_sel) > max_inputs:
                    curr_sel = curr_sel[:max_inputs]
                    
                curr_val = sum(u["value_sats"] for u in curr_sel)
                curr_final_vbytes = estimate_vbytes(curr_sel, tx_outputs_count, None)
                curr_actual_fee = ceil(curr_final_vbytes * fee_rate)
                
                # Cannot afford send all if fee is larger than selected utxos
                if curr_val >= curr_actual_fee:
                    curr_has_change = False
                    curr_expected_change = 0
                    curr_dropped_dust = 0
                    valid_plan = True
                
            if valid_plan:
                # Multi-Objective Cost Model Scoring
                # 1. We penalize large absolute fees (Weight 1.0)
                # 2. We penalize high input counts (Weight: 10 sats per input penalty) to keep tx simple
                # 3. We penalize change outputs (Weight: 50 sats) to optimize privacy and dust
                
                cost = curr_actual_fee + (len(curr_sel) * 10) + (50 if curr_has_change else 0)
                
                if cost < best_cost:
                    best_cost = cost
                    canonical_name = "blackjack" if strat_name.startswith("blackjack") else strat_name
                    best_plan = {
                        "sel": curr_sel,
                        "val": curr_val,
                        "has_change": curr_has_change,
                        "exp_change": curr_expected_change,
                        "fee": curr_actual_fee,
                        "vbytes": curr_final_vbytes,
                        "dust": curr_dropped_dust,
                        "name": canonical_name
                    }
                    
        if bnb_match is not None and requested_strategy in ["auto", "bnb"]:
            curr_sel = bnb_match
            curr_val = sum(u["value_sats"] for u in curr_sel)
            curr_final_vbytes = estimate_vbytes(curr_sel, tx_outputs_count, None)
            curr_actual_fee = curr_val - target_value
            
            cost = curr_actual_fee + (len(curr_sel) * 10) # 0 penalty for change
            
            if cost < best_cost or requested_strategy == "bnb":
                best_cost = cost
                best_plan = {
                    "sel": curr_sel,
                    "val": curr_val,
                    "has_change": False,
                    "exp_change": 0,
                    "fee": curr_actual_fee,
                    "vbytes": curr_final_vbytes,
                    "dust": 0,
                    "name": "branch_and_bound"
                }

        if not best_plan:
            error_exit("INSUFFICIENT_FUNDS", "Not enough funds to cover payments and fee", output_path)
            
        selected_utxos = best_plan["sel"]
        current_value = best_plan["val"]
        has_change = best_plan["has_change"]
        expected_change = best_plan["exp_change"]
        actual_fee = best_plan["fee"]
        final_vbytes = best_plan["vbytes"]
        dropped_dust = best_plan["dust"]
        applied_strategy = best_plan["name"]

    if send_all_payment_idx is not None:
        target_value = current_value - actual_fee
        if target_value < 0:
            error_exit("INSUFFICIENT_FUNDS", "Not enough funds to cover fee in send_all", output_path)
            
        payments[send_all_payment_idx]["value_sats"] = target_value

    if not final_vbytes:
        error_exit("INSUFFICIENT_FUNDS", "Not enough funds to cover payments and fee", output_path)

    # Actual Check: The fee actualized must at least cover the absolute minimum fee required for the base bytes
    if actual_fee < ceil(final_vbytes * fee_rate):
        error_exit("INSUFFICIENT_FUNDS", "Not enough funds to cover payments and fee", output_path)
    
    # In some cases the fee might be *technically* correct for the base byte size (no change) but the value allocated is slightly less,
    # let's be strict: if current_value is strictly less than target_value + expected_change + actual_fee
    if current_value < target_value + expected_change + actual_fee:
        error_exit("INSUFFICIENT_FUNDS", "Not enough funds to cover payments and fee", output_path)
        
    policy = fixture.get("policy", {})
    if "max_inputs" in policy and len(selected_utxos) > policy["max_inputs"]:
        error_exit("POLICY_VIOLATION", f"Exceeded max_inputs of {policy['max_inputs']}", output_path)

    # Sequence and Locktime Logic
    rbf = fixture.get("rbf", False)
    locktime = fixture.get("locktime")
    current_height = fixture.get("current_height")

    if rbf:
        nSequence = 0xFFFFFFFD
    elif locktime is not None:
        nSequence = 0xFFFFFFFE
    else:
        nSequence = 0xFFFFFFFF

    nLockTime = 0
    if locktime is not None:
        nLockTime = locktime
    elif rbf and current_height is not None:
        nLockTime = current_height

    locktime_type = "none"
    if nLockTime > 0:
        if nLockTime < 500000000:
            locktime_type = "block_height"
        else:
            locktime_type = "unix_timestamp"

    outputs = []
    out_idx = 0
    for p in payments:
        outputs.append({
            "n": out_idx,
            "value_sats": p["value_sats"],
            "script_pubkey_hex": p["script_pubkey_hex"],
            "script_type": p["script_type"],
            "address": p.get("address", ""),
            "is_change": False
        })
        out_idx += 1

    change_index = None
    if has_change and change_template:
        outputs.append({
            "n": out_idx,
            "value_sats": expected_change,
            "script_pubkey_hex": change_template["script_pubkey_hex"],
            "script_type": change_template["script_type"],
            "address": change_template.get("address", ""),
            "is_change": True
        })
        change_index = out_idx
        out_idx += 1

    # Construct the base transaction
    import binascii
    from collections import OrderedDict
    
    version = 2
    tx_in_bytes = b""
    
    # Write inputs count
    def varint(n):
        if n < 0xfd: return bytes([n])
        elif n <= 0xffff: return b"\xfd" + n.to_bytes(2, "little")
        elif n <= 0xffffffff: return b"\xfe" + n.to_bytes(4, "little")
        else: return b"\xff" + n.to_bytes(8, "little")
        
    tx_in_bytes += varint(len(selected_utxos))
    
    for inp in selected_utxos:
        # txid is hex string - PSBT global tx requires the little-endian sequence but we just reversed it again during signature derivation.
        txid_bytes = bytes.fromhex(inp["txid"])[::-1]
        vout_bytes = inp["vout"].to_bytes(4, "little")
        script_sig_len = b"\x00" 
        sequence_bytes = nSequence.to_bytes(4, "little")
        tx_in_bytes += txid_bytes + vout_bytes + script_sig_len + sequence_bytes

    tx_out_bytes = b""
    tx_out_bytes += varint(len(outputs))
    for out in outputs:
        value_bytes = out["value_sats"].to_bytes(8, "little")
        script_pubkey = bytes.fromhex(out["script_pubkey_hex"])
        script_len = varint(len(script_pubkey))
        tx_out_bytes += value_bytes + script_len + script_pubkey
        
    locktime_bytes = nLockTime.to_bytes(4, "little")
    version_bytes = version.to_bytes(4, "little")
    
    global_tx = version_bytes + tx_in_bytes + tx_out_bytes + locktime_bytes

    # Build PSBT format
    # global map: key 0x00, value global_tx
    global_map = b"\x01\x00" + varint(len(global_tx)) + global_tx + b"\x00"
    
    inputs_map = b""
    for inp in selected_utxos:
        # witness utxo: key 0x01
        script_pubkey = bytes.fromhex(inp["script_pubkey_hex"])
        amount = inp["value_sats"].to_bytes(8, "little")
        script_len = varint(len(script_pubkey))
        wit_utxo = amount + script_len + script_pubkey
        
        inputs_map += b"\x01\x01" + varint(len(wit_utxo)) + wit_utxo + b"\x00"
        
    outputs_map = b""
    for _ in outputs:
        # empty output map
        outputs_map += b"\x00"
        
    magic = b"psbt\xff"
    psbt_raw = magic + global_map + inputs_map + outputs_map
    
    psbt_b64 = base64.b64encode(psbt_raw).decode('utf-8')

    selected_txids = {(u["txid"], u["vout"]) for u in selected_utxos}
    unused_utxos = [u for u in fixture["utxos"] if (u["txid"], u["vout"]) not in selected_txids]
    total_unused_value = sum(u["value_sats"] for u in unused_utxos)

    change_value = expected_change if has_change else 0

    report = {
        "ok": True,
        "network": network,
        "strategy": applied_strategy,
        "selected_inputs": selected_utxos,
        "total_utxos": len(fixture["utxos"]),
        "unused_utxos": unused_utxos,
        "total_unused_value": total_unused_value,
        "change_value": change_value,
        "outputs": outputs,
        "change_index": change_index,
        "fee_sats": actual_fee,
        "fee_rate_sat_vb": actual_fee / final_vbytes if final_vbytes else 0,
        "vbytes": final_vbytes,
        "rbf_signaling": rbf,
        "locktime": nLockTime,
        "locktime_type": locktime_type,
        "psbt_base64": psbt_b64,
        "warnings": []
    }
    
    # -----------------------------------------------------------------------
    # Required warnings (per spec)
    # -----------------------------------------------------------------------
    if not has_change:
        report["warnings"].append({"code": "SEND_ALL"})
        if dropped_dust > 0 and dropped_dust < 546:
            report["warnings"].append({"code": "DUST_CHANGE"})
    elif has_change and expected_change < 546:
        report["warnings"].append({"code": "DUST_CHANGE"})

    if rbf:
        report["warnings"].append({"code": "RBF_SIGNALING"})

    fee_rate_actual = actual_fee / final_vbytes if final_vbytes else 0
    if actual_fee > 1_000_000 or fee_rate_actual > 200:
        report["warnings"].append({"code": "HIGH_FEE"})

    # -----------------------------------------------------------------------
    # Extra wallet-safety warnings (informational)
    # -----------------------------------------------------------------------

    # LOW_FEE: rate < 2 sat/vB — likely to be stuck in mempool
    if 0 < fee_rate_actual < 2:
        report["warnings"].append({
            "code": "LOW_FEE",
            "message": f"Fee rate {fee_rate_actual:.2f} sat/vB is very low and may result in a slow or stuck transaction."
        })

    # MANY_INPUTS: > 50 inputs — large tx, slow propagation, privacy risk
    if len(selected_utxos) > 50:
        report["warnings"].append({
            "code": "MANY_INPUTS",
            "message": f"{len(selected_utxos)} inputs selected. Large input counts increase transaction size and reduce privacy."
        })

    # LARGE_TX: > 10,000 vbytes — non-standard in some relay policies
    if final_vbytes > 10_000:
        report["warnings"].append({
            "code": "LARGE_TX",
            "message": f"Transaction is {final_vbytes} vbytes. Some nodes may not relay transactions over 10,000 vbytes."
        })

    # NO_LOCKTIME_PROTECTION: no RBF and no locktime — fee-sniping vulnerable
    if not rbf and nLockTime == 0:
        report["warnings"].append({
            "code": "NO_LOCKTIME_PROTECTION",
            "message": "Transaction has no RBF signaling and no locktime. Consider enabling RBF or setting a locktime for anti-fee-sniping protection."
        })

    # CONSOLIDATION: many small inputs being swept (≥ 10 inputs)
    if len(selected_utxos) >= 10:
        avg_input_value = sum(u["value_sats"] for u in selected_utxos) / len(selected_utxos)
        if avg_input_value < 10_000:
            report["warnings"].append({
                "code": "CONSOLIDATION",
                "message": f"Sweeping {len(selected_utxos)} small UTXOs (avg {avg_input_value:.0f} sats each). Fee overhead per UTXO is high."
            })

    with open(output_path, "w") as f:
        json.dump(report, f, indent=2)

if __name__ == "__main__":
    main()
