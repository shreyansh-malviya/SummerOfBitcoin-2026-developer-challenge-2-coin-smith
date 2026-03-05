import sys
import json
import base64
import hashlib
from fastecdsa.curve import secp256k1
from fastecdsa.point import Point
import fastecdsa.ecdsa
import binascii

def sha256(data): return hashlib.sha256(data).digest()
def hash256(data): return sha256(sha256(data))

def encode_int(n):
    """DER-encode a positive integer (strips leading zero bytes, then pads if high bit set)."""
    sb = n.to_bytes((n.bit_length() + 7) // 8, 'big') if n > 0 else b'\x00'
    if sb[0] & 0x80:
        sb = b'\x00' + sb
    return b'\x02' + bytes([len(sb)]) + sb

def read_varint(b, offset):
    prefix = b[offset]
    if prefix < 0xfd: return prefix, offset + 1
    elif prefix == 0xfd: return int.from_bytes(b[offset+1:offset+3], 'little'), offset + 3
    elif prefix == 0xfe: return int.from_bytes(b[offset+1:offset+5], 'little'), offset + 5
    else: return int.from_bytes(b[offset+1:offset+9], 'little'), offset + 9

def to_varint(n):
    if n < 0xfd: return bytes([n])
    elif n <= 0xffff: return b"\xfd" + n.to_bytes(2, "little")
    elif n <= 0xffffffff: return b"\xfe" + n.to_bytes(4, "little")
    else: return b"\xff" + n.to_bytes(8, "little")

def parse_map(b, offset):
    parsed_map = {}
    while offset < len(b) and b[offset] != 0x00:
        key_len, offset = read_varint(b, offset)
        key = b[offset:offset+key_len]
        offset += key_len
        val_len, offset = read_varint(b, offset)
        val = b[offset:offset+val_len]
        offset += val_len
        parsed_map[key] = val
    if offset < len(b) and b[offset] == 0x00:
        offset += 1 # skip 0x00 separator
    return parsed_map, offset

def main():
    if len(sys.argv) < 3:
        print("Usage: python3 sign_psbt.py <out_fixture.json> <privkey_hex>")
        sys.exit(1)
        
    out_json = sys.argv[1]
    privkey_hex = sys.argv[2]
    privkey_int = int(privkey_hex, 16)
    
    with open(out_json) as f:
        data = json.load(f)
        
    psbt_b64 = data["psbt_base64"]
    b = base64.b64decode(psbt_b64)
    
    if b[:5] != b"psbt\xff":
        print("Invalid PSBT magic")
        sys.exit(1)
        
    offset = 5
    global_map, offset = parse_map(b, offset)
    global_tx = global_map[b'\x00']
    
    tx_offset = 0
    version = global_tx[tx_offset:tx_offset+4]
    tx_offset += 4
    
    in_count, tx_offset = read_varint(global_tx, tx_offset)
    inputs = []
    for _ in range(in_count):
        txid = global_tx[tx_offset:tx_offset+32]
        tx_offset += 32
        vout = global_tx[tx_offset:tx_offset+4]
        tx_offset += 4
        script_len, next_offset = read_varint(global_tx, tx_offset)
        script_sig = global_tx[next_offset:next_offset+script_len]
        tx_offset = next_offset + script_len
        sequence = global_tx[tx_offset:tx_offset+4]
        tx_offset += 4
        inputs.append({
            "txid": txid,
            "vout": vout,
            "sequence": sequence
        })
        
    out_count, tx_offset = read_varint(global_tx, tx_offset)
    outputs = []
    for _ in range(out_count):
        value = global_tx[tx_offset:tx_offset+8]
        tx_offset += 8
        script_len, next_offset = read_varint(global_tx, tx_offset)
        script_pubkey = global_tx[next_offset:next_offset+script_len]
        tx_offset = next_offset + script_len
        outputs.append({
            "value": value,
            "script_pubkey": script_pubkey
        })
        
    locktime = global_tx[tx_offset:tx_offset+4]
    
    print(f"Parsed Global TX: {in_count} inputs, {out_count} outputs")
    
    input_maps = []
    for _ in range(in_count):
        imap, offset = parse_map(b, offset)
        input_maps.append(imap)
        
    pub_pt = privkey_int * secp256k1.G
    prefix = b'\x02' if pub_pt.y % 2 == 0 else b'\x03'
    pub_key_bytes = prefix + pub_pt.x.to_bytes(32, 'big')
    
    hash_prevouts = b""
    for inp in inputs:
        hash_prevouts += inp["txid"] + inp["vout"]
    hash_prevouts = hash256(hash_prevouts)
    
    hash_sequence = b""
    for inp in inputs:
        hash_sequence += inp["sequence"]
    hash_sequence = hash256(hash_sequence)
    
    hash_outputs = b""
    for output in outputs:
        hash_outputs += output["value"] + to_varint(len(output["script_pubkey"])) + output["script_pubkey"]
    hash_outputs = hash256(hash_outputs)
    
    final_tx_inputs = []
    
    for i, inp in enumerate(inputs):
        imap = input_maps[i]
        wit_data = b'\x00'
        
        if b'\x01' in imap:
            wit_utxo = imap[b'\x01']
            val = wit_utxo[:8]
            spk_len, sp_off = read_varint(wit_utxo, 8)
            spk = wit_utxo[sp_off:sp_off+spk_len]
            
            if spk.startswith(b'\x00\x14'):
                pubkey_hash = spk[2:22]
                h = hashlib.new('ripemd160')
                h.update(sha256(pub_key_bytes))
                derived_hash = h.digest()
                if derived_hash == pubkey_hash:
                    # Input matches the private key — sign it
                    script_code = b'\x19\x76\xa9\x14' + pubkey_hash + b'\x88\xac'
                    sighash_type = (1).to_bytes(4, 'little')
                    
                    preimage = version + hash_prevouts + hash_sequence + inp["txid"] + inp["vout"] + script_code + val + inp["sequence"] + hash_outputs + locktime + sighash_type
                    
                    digest = hash256(preimage)
                    r, s = fastecdsa.ecdsa.sign(digest, privkey_int, curve=secp256k1, prehashed=True)
                    
                    if s > secp256k1.q // 2:
                        s = secp256k1.q - s
                        
                    der_sig = encode_int(r) + encode_int(s)
                    der_sig = b'\x30' + bytes([len(der_sig)]) + der_sig
                    der_sig += b'\x01' # SIGHASH_ALL
                    
                    # 2 items in witness array: sig + pubkey
                    wit_data = to_varint(len(der_sig)) + der_sig + to_varint(len(pub_key_bytes)) + pub_key_bytes
        
        final_tx_inputs.append((inp, wit_data))
        
    print("Building final tx hex...")
    
    # 1. Version (4 bytes)
    # 2. Marker (1 byte, 0x00) + Flag (1 byte, 0x01) for segwit
    final_tx = version + b'\x00\x01' 
    
    # 3. Input Count
    final_tx += to_varint(in_count)
    
    # 4. Inputs
    for inp in inputs:
        # txid is stored in the PSBT global TX in little-endian (internal byte order)
        # builder.py already reversed it when packing - we use it as-is here
        final_tx += inp["txid"]
        final_tx += inp["vout"]
        # script_sig len (0x00 for P2WPKH final tx)
        final_tx += b'\x00'
        final_tx += inp["sequence"]
        
    # 5. Output Count
    final_tx += to_varint(out_count)
    
    # 6. Outputs
    for output in outputs:
        # value (8 bytes, little endian)
        final_tx += output["value"]
        # scriptPubKey size + scriptPubKey
        final_tx += to_varint(len(output["script_pubkey"])) + output["script_pubkey"]
        
    # 7. Witness Data (array of array of bytes per input)
    for inp, wit in final_tx_inputs:
        # For a standard P2WPKH, the witness is 2 items: [signature, pubkey]
        if wit != b'\x00':
            # Our wit variable already contains: to_varint(len(sig)) + sig + to_varint(len(pubkey)) + pubkey
            # But the witness block for this input needs to start with the number of items (0x02)
            final_tx += b'\x02' + wit
        else:
            final_tx += b'\x00' # No witness for this input
            
    # 8. Locktime (4 bytes)
    final_tx += locktime
    
    final_hex = final_tx.hex()
    print(f"\nFinal Transaction Hex:\n{final_hex}")
    
    with open("final_tx.hex", "w") as f:
        f.write(final_hex + "\n")
        
    print("Done! Check final_tx.hex.")

if __name__ == "__main__":
    main()
