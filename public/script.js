// ─── BIP-380 Watch-Only Descriptor Checksum ─────────────────────────────────
// Implements the exact polynomial from the BIP-380 specification.
// https://github.com/bitcoin/bips/blob/master/bip-0380.mediawiki
const DESC_INPUT_CHARSET =
    "0123456789()[],'/*abcdefgh@:$%{}IJKLMNOPQRSTUVWXYZ&+-.;<=>?!^_|~" +
    "ijklmnopqrstuvwxyzABCDEFGH`#\"\\ ";
const DESC_CHECKSUM_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function _descPolymod(symbols) {
    const GEN = [0xf5dee51989n, 0xa9fdca3312n, 0x1bab10e32dn, 0x3706b1677an, 0x644d626ffdn];
    let chk = 1n;
    for (const v of symbols) {
        const top = chk >> 35n;
        chk = (chk & 0x7fffffffffn) << 5n ^ BigInt(v);
        for (let i = 0; i < 5; i++) chk ^= ((top >> BigInt(i)) & 1n) ? GEN[i] : 0n;
    }
    return chk ^ 1n;
}

function _descExpand(s) {
    const groups = [], symbols = [];
    for (const c of s) {
        const v = DESC_INPUT_CHARSET.indexOf(c);
        if (v === -1) return null;
        symbols.push(v & 31);
        groups.push(v >> 5);
        if (groups.length === 3) {
            symbols.splice(symbols.length - 3, 0, groups[0] * 9 + groups[1] * 3 + groups[2]);
            groups.length = 0;
        }
    }
    if (groups.length) {
        symbols.splice(
            symbols.length - groups.length, 0,
            groups[0] * (groups.length >= 2 ? 9 : 1) + (groups.length >= 2 ? groups[1] * 3 : 0)
        );
    }
    return symbols;
}

// Creates a valid addr() descriptor with BIP-380 checksum from a Bitcoin address.
// Works with any address format: bech32 (bc1/tb1), P2PKH (1/m/n), P2SH (3/2).
function makeAddrDescriptor(address) {
    if (!address) return null;
    const base = `addr(${address})`;
    const expanded = _descExpand(base);
    if (!expanded) return null;
    const checksum = _descPolymod([...expanded, 0, 0, 0, 0, 0, 0, 0, 0]);
    const suffix = Array.from({ length: 8 }, (_, i) =>
        DESC_CHECKSUM_CHARSET[Number((checksum >> BigInt(5 * (7 - i))) & 31n)]
    ).join('');
    return `${base}#${suffix}`;
}

lucide.createIcons();

document.addEventListener('DOMContentLoaded', () => {
    const fixtureSelector = document.getElementById('fixture-selector');
    const fileInput = document.getElementById('json-file');
    const lblFile = document.getElementById('lbl-file');
    const buildBtn = document.getElementById('build-btn');

    const loadingView = document.getElementById('loading');
    const dashboardView = document.getElementById('dashboard');

    // Copy PSBT to clipboard
    const copyPsbtBtn = document.getElementById('copy-psbt-btn');
    if (copyPsbtBtn) {
        copyPsbtBtn.addEventListener('click', () => {
            const psbtInput = document.getElementById('stat-psbt');
            if (psbtInput && psbtInput.value && psbtInput.value !== '--') {
                navigator.clipboard.writeText(psbtInput.value).then(() => {
                    const originalHTML = copyPsbtBtn.innerHTML;
                    copyPsbtBtn.innerHTML = '<i data-lucide="check" style="color:#10b981;"></i>';
                    lucide.createIcons();
                    setTimeout(() => {
                        copyPsbtBtn.innerHTML = originalHTML;
                        lucide.createIcons();
                    }, 2000);
                }).catch(err => console.error('Failed to copy PSBT:', err));
            }
        });
    }

    // Copy Final TX Hex to clipboard
    const copyTxBtn = document.getElementById('copy-tx-btn');
    if (copyTxBtn) {
        copyTxBtn.addEventListener('click', () => {
            const txInput = document.getElementById('final-tx-hex');
            if (txInput && txInput.value && !txInput.value.includes('Awaiting')) {
                navigator.clipboard.writeText(txInput.value).then(() => {
                    const originalHTML = copyTxBtn.innerHTML;
                    copyTxBtn.innerHTML = '<i data-lucide="check" style="color:#10b981;"></i>';
                    lucide.createIcons();
                    setTimeout(() => {
                        copyTxBtn.innerHTML = originalHTML;
                        lucide.createIcons();
                    }, 2000);
                }).catch(err => console.error('Failed to copy TX Hex:', err));
            }
        });
    }

    // Copy Watch-Only Descriptors
    const copyDescBtn = document.getElementById('copy-desc-btn');
    if (copyDescBtn) {
        copyDescBtn.addEventListener('click', () => {
            const descArea = document.getElementById('descriptors-output');
            if (descArea && descArea.value) {
                navigator.clipboard.writeText(descArea.value).then(() => {
                    const orig = copyDescBtn.innerHTML;
                    copyDescBtn.innerHTML = '<i data-lucide="check" style="color:#a78bfa;"></i>';
                    lucide.createIcons();
                    setTimeout(() => { copyDescBtn.innerHTML = orig; lucide.createIcons(); }, 2000);
                }).catch(err => console.error('Failed to copy descriptors:', err));
            }
        });
    }

    // ── Pre-flight check for signing ─────────────────────────────────────────
    // Validates script types and PSBT presence WITHOUT checking private key match.
    // Returns { ok: boolean, reason: string }
    function canSign(data) {
        if (!data || !data.psbt_base64) return { ok: false, reason: 'No PSBT available yet — build a transaction first.' };
        if (!data.selected_inputs || data.selected_inputs.length === 0) return { ok: false, reason: 'No inputs selected in this transaction.' };
        const unsupported = data.selected_inputs.filter(i => i.script_type && i.script_type !== 'p2wpkh');
        if (unsupported.length > 0) {
            const types = [...new Set(unsupported.map(i => i.script_type))].join(', ');
            return { ok: false, reason: `Signer only supports P2WPKH inputs. Found unsupported type(s): ${types}.` };
        }
        return { ok: true, reason: 'Inputs are P2WPKH — ready to sign.' };
    }

    // Handle PSBT Signing
    const signPsbtBtn = document.getElementById('sign-psbt-btn');
    const privKeyInput = document.getElementById('signer-private-key');
    const finalTxOutput = document.getElementById('final-tx-hex');

    if (signPsbtBtn) {
        signPsbtBtn.addEventListener('click', async () => {
            const psbtBase64 = document.getElementById('stat-psbt').value;

            if (!psbtBase64 || psbtBase64 === '--') {
                alert("No PSBT available to sign. Please build a transaction first.");
                return;
            }

            const originalBtnHtml = signPsbtBtn.innerHTML;
            signPsbtBtn.innerHTML = '<div class="spinner" style="width:16px;height:16px;border-width:2px;display:inline-block;vertical-align:middle;"></div> Signing...';
            signPsbtBtn.disabled = true;

            try {
                const res = await fetch('/api/sign', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        psbt_base64: psbtBase64
                    })
                });

                const data = await res.json();

                if (data.ok && data.final_tx_hex) {
                    finalTxOutput.value = data.final_tx_hex;
                    finalTxOutput.style.color = '#38bdf8'; // turn blue to indicate success
                    finalTxOutput.style.borderColor = 'rgba(56, 189, 248, 0.4)';
                } else {
                    alert(`Signing Error: ${data.error ? data.error.message : 'Unknown error'}`);
                    finalTxOutput.value = 'Signing Failed';
                    finalTxOutput.style.color = '#ef4444';
                }
            } catch (err) {
                alert("Network error communicating with signing API.");
            } finally {
                signPsbtBtn.innerHTML = originalBtnHtml;
                signPsbtBtn.disabled = false;
                lucide.createIcons();
            }
        });
    }

    let currentFixtureData = null;

    // Fetch fixtures on load
    fetch('/api/fixtures')
        .then(res => res.json())
        .then(data => {
            if (data.ok) {
                const stdGroup = document.getElementById('std-group');

                data.standard.forEach(f => {
                    const opt = document.createElement('option');
                    opt.value = `std|${f}`; opt.textContent = f;
                    stdGroup.appendChild(opt);
                });
            }
        });

    fixtureSelector.addEventListener('change', async (e) => {
        if (!e.target.value) return;
        const [type, name] = e.target.value.split('|');
        lblFile.textContent = "Upload JSON";

        try {
            const res = await fetch(`/api/fixture/${type}/${name}`);
            const data = await res.json();
            if (data.ok) {
                currentFixtureData = data.data;
            } else {
                alert(data.error.message);
            }
        } catch (err) {
            console.error(err);
        }
    });

    fileInput.addEventListener('change', (e) => {
        if (!e.target.files.length) return;
        const file = e.target.files[0];
        lblFile.textContent = file.name;
        fixtureSelector.value = "";

        const reader = new FileReader();
        reader.onload = (ev) => {
            try {
                currentFixtureData = JSON.parse(ev.target.result);
            } catch (err) {
                alert("Invalid JSON file uploaded.");
            }
        };
        reader.readAsText(file);
    });

    buildBtn.addEventListener('click', async () => {
        if (!currentFixtureData) {
            alert("Please select or upload a fixture first.");
            return;
        }

        const strategy = document.getElementById('strategy-selector').value;
        const payload = { ...currentFixtureData, strategy: strategy };

        dashboardView.classList.add('hidden');
        loadingView.classList.remove('hidden');

        try {
            const res = await fetch('/api/build', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await res.json();

            loadingView.classList.add('hidden');

            if (data.ok) {
                renderDashboard(data);
            } else {
                alert(`Build Error: [${data.error.code}] ${data.error.message}`);
            }
        } catch (err) {
            loadingView.classList.add('hidden');
            alert("Network error communicating with builder API.");
        }
    });

    function renderDashboard(data) {
        dashboardView.classList.remove('hidden');

        // Meta
        document.getElementById('stat-network').textContent = data.network || 'mainnet';
        document.getElementById('stat-strategy').textContent = (data.strategy || 'greedy').replace('_', ' ');
        document.getElementById('stat-vbytes').textContent = data.vbytes;
        document.getElementById('stat-fee').textContent = data.fee_sats.toLocaleString();
        document.getElementById('stat-fee-rate').textContent = data.fee_rate_sat_vb.toFixed(2);

        const usedCount = data.selected_inputs.length;
        const totalCount = data.total_utxos || usedCount;
        document.getElementById('stat-utxos-used').textContent = usedCount;
        document.getElementById('stat-utxos-label').textContent = `of ${totalCount} available`;

        document.getElementById('stat-rbf').innerHTML = data.rbf_signaling
            ? `<span style="color:#10B981"><i data-lucide="check-circle" style="width:16px;"></i> Enabled</span>`
            : `<span style="color:#ef4444"><i data-lucide="x-circle" style="width:16px;"></i> Disabled</span>`;

        document.getElementById('stat-locktime').textContent = data.locktime;
        document.getElementById('stat-locktime-type').textContent = (data.locktime_type || 'none').replace('_', ' ');
        document.getElementById('stat-psbt').value = data.psbt_base64 || "Missing PSBT string";

        // ── Pre-flight gate: enable/disable the Sign button based on script type ──
        const signBtn = document.getElementById('sign-psbt-btn');
        const txHexEl = document.getElementById('final-tx-hex');
        if (signBtn) {
            const check = canSign(data);
            signBtn.disabled = !check.ok;
            signBtn.title = check.reason;
            signBtn.style.opacity = check.ok ? '1' : '0.45';
            signBtn.style.cursor = check.ok ? 'pointer' : 'not-allowed';
        }
        // Clear the TX hex output so it's blank until actually signed
        if (txHexEl) {
            txHexEl.value = '';
            txHexEl.style.color = '#4b5563';
            txHexEl.placeholder = 'Click \'Sign & Finalize\' to generate...';
        }

        // Warnings
        const WARNING_META = {
            // --- Required (spec) ---
            SEND_ALL: { icon: 'send', color: '#f97316', label: 'Send All', desc: 'No change output was created — all leftover value was consumed as fee.' },
            DUST_CHANGE: { icon: 'package', color: '#eab308', label: 'Dust Change', desc: 'Change output is below the 546-sat dust threshold and was dropped.' },
            RBF_SIGNALING: { icon: 'refresh-cw', color: '#38bdf8', label: 'RBF Enabled', desc: 'Transaction opts into Replace-By-Fee (BIP-125). It can be fee-bumped before confirmation.' },
            HIGH_FEE: { icon: 'trending-up', color: '#ef4444', label: 'High Fee', desc: 'Fee exceeds 1,000,000 sats or 200 sat/vB. Double-check before broadcasting.' },
            // --- Extra (wallet safety) ---
            LOW_FEE: { icon: 'trending-down', color: '#eab308', label: 'Low Fee', desc: 'Fee rate is below 2 sat/vB. Transaction may be stuck in the mempool for a long time.' },
            MANY_INPUTS: { icon: 'layers', color: '#fb923c', label: 'Many Inputs', desc: 'Over 50 inputs selected. Large input count increases tx size, fees, and reduces privacy.' },
            LARGE_TX: { icon: 'database', color: '#f43f5e', label: 'Large Transaction', desc: 'Transaction exceeds 10,000 vbytes. Some nodes may refuse to relay it.' },
            NO_LOCKTIME_PROTECTION: { icon: 'shield-off', color: '#94a3b8', label: 'No Timelock Protection', desc: 'No RBF signaling or locktime set. Transaction is vulnerable to fee-sniping attacks.' },
            CONSOLIDATION: { icon: 'git-merge', color: '#34d399', label: 'UTXO Consolidation', desc: 'Many small UTXOs are being swept. Fee overhead per UTXO is high but this cleans up your wallet.' },
        };

        const wBox = document.getElementById('warnings-box');
        if (data.warnings && data.warnings.length > 0) {
            wBox.classList.remove('hidden');
            wBox.innerHTML = '';
            data.warnings.forEach(w => {
                const meta = WARNING_META[w.code] || { icon: 'alert-triangle', color: '#f59e0b', label: w.code.replace(/_/g, ' '), desc: '' };
                // use message from backend if provided, else fallback to frontend meta
                const description = w.message || meta.desc;
                const div = document.createElement('div');
                div.className = 'warning-item';
                div.style.borderLeftColor = meta.color;
                div.innerHTML = `
                    <div class="warning-header">
                        <i data-lucide="${meta.icon}" style="color:${meta.color};width:16px;height:16px;flex-shrink:0;"></i>
                        <strong style="color:${meta.color};">${meta.label}</strong>
                        <span class="warning-code-badge">${w.code}</span>
                        ${meta.desc ? `<span class="tip" tabindex="0" style="margin-left:4px;">i<span class="tip-box">${meta.desc}</span></span>` : ''}
                    </div>
                    ${description ? `<div class="warning-desc">${description}</div>` : ''}
                `;
                wBox.appendChild(div);
            });
        } else {
            wBox.classList.add('hidden');
        }

        // ─── Privacy Score Engine (Multi-Heuristic) ───────────────────────────
        // Starts at 100 and deducts points for each detected privacy leak.
        // Based on real Bitcoin wallet analysis techniques.
        let privacyScore = 100;
        let privacyWarnings = [];
        let privacyGood = [];

        const inputs = data.selected_inputs || [];
        const outputs = data.outputs || [];
        const changeIdx = data.change_index;

        // ── Helpers ──────────────────────────────────────────────────────────
        const identity = o => o.address || o.script_pubkey_hex || '';
        const isRound = v => v > 0 && (v % 10000 === 0 || v % 100000 === 0);

        // 1. Input Address Reuse (-25)
        //    Multiple inputs from the same script prove common ownership to
        //    anyone inspecting the blockchain.
        const inputIds = inputs.map(identity).filter(Boolean);
        const uniqueInputIds = new Set(inputIds);
        if (inputIds.length > 0 && uniqueInputIds.size < inputIds.length) {
            const reused = inputIds.length - uniqueInputIds.size;
            privacyScore -= 25;
            privacyWarnings.push({
                badge: 'INPUT REUSE',
                text: `${reused} input${reused > 1 ? 's' : ''} reuse the same address — they are provably linked on-chain.`,
                color: '#eab308', icon: 'alert-triangle'
            });
        } else if (inputIds.length > 0) {
            privacyGood.push('All inputs use distinct addresses.');
        }

        // 2. Change Linkage (-35)
        //    If the change output uses a script that was already spent as an input,
        //    observers can trivially distinguish payment from change.
        if (changeIdx !== null && changeIdx !== undefined) {
            const changeOut = outputs.find(o => o.n === changeIdx);
            if (changeOut) {
                const chId = identity(changeOut);
                if (chId && uniqueInputIds.has(chId)) {
                    privacyScore -= 35;
                    privacyWarnings.push({
                        badge: 'CHANGE LINKAGE',
                        text: 'Change returns to an input address — the payment flow is fully transparent to observers.',
                        color: '#f97316', icon: 'alert-circle'
                    });
                } else {
                    privacyGood.push('Change uses a fresh address not seen in the inputs.');
                }
            }
        }

        // 3. Mixed Input Script Types (-15)
        //    If inputs have heterogeneous script types (e.g. mixing p2wpkh and
        //    p2pkh), analysts know a single wallet aggregated them. Homogeneous
        //    inputs look like any standard wallet.
        const scriptTypes = new Set(inputs.map(i => i.script_type).filter(Boolean));
        if (scriptTypes.size > 1) {
            privacyScore -= 15;
            privacyWarnings.push({
                badge: 'MIXED SCRIPT TYPES',
                text: `Inputs use ${scriptTypes.size} different script types (${[...scriptTypes].join(', ')}). This is a strong wallet fingerprint.`,
                color: '#eab308', icon: 'layers'
            });
        }

        // 4. Round-Number Payment Heuristic (-15)
        //    When a payment output is a suspiciously round number (e.g. 50,000 sats
        //    or 0.01 BTC), chain analysts can identify it as the "intended" payment
        //    rather than organic change, breaking ambiguity.
        const paymentOutputs = outputs.filter(o => o.n !== changeIdx);
        const hasRoundPayment = paymentOutputs.some(o => isRound(o.value_sats));
        if (hasRoundPayment) {
            privacyScore -= 15;
            privacyWarnings.push({
                badge: 'ROUND AMOUNT',
                text: 'A payment output is a round number — analysts can fingerprint it as the intentional payment vs change.',
                color: '#94a3b8', icon: 'circle'
            });
        }

        // 5. Unnecessary Inputs (-10)
        //    Using more inputs than strictly needed (over-funding) leaks wallet
        //    structure by exposing additional UTXOs. Ideally you spend the minimum
        //    number of inputs to cover the target.
        if (inputs.length > 3) {
            privacyScore -= 10;
            privacyWarnings.push({
                badge: 'MANY INPUTS',
                text: `${inputs.length} inputs selected. Fewer inputs reduce the information exposed about your UTXO set.`,
                color: '#94a3b8', icon: 'list'
            });
        }

        // 6. No-Change (Send-All) Fingerprint (-10)
        //    A transaction with no change output is an immediate signal that it's
        //    a "send all" operation. While sometimes unavoidable, it reveals the
        //    sender's intent with certainty.
        const hasChange = changeIdx !== null && changeIdx !== undefined &&
            outputs.some(o => o.n === changeIdx);
        if (!hasChange && paymentOutputs.length > 0) {
            privacyScore -= 10;
            privacyWarnings.push({
                badge: 'SEND-ALL',
                text: 'No change output exists — the transaction shape reveals this is a sweep or send-all.',
                color: '#94a3b8', icon: 'arrow-right'
            });
        }

        // ── Clamp to [0, 100] and pick color tier ────────────────────────────
        privacyScore = Math.max(0, Math.min(100, privacyScore));

        let scoreColor, scoreLabel;
        if (privacyScore >= 85) { scoreColor = 'var(--neon-green)'; scoreLabel = 'Excellent'; }
        else if (privacyScore >= 65) { scoreColor = '#84cc16'; scoreLabel = 'Good'; }
        else if (privacyScore >= 45) { scoreColor = 'var(--neon-yellow)'; scoreLabel = 'Fair'; }
        else if (privacyScore >= 25) { scoreColor = 'var(--neon-orange)'; scoreLabel = 'Poor'; }
        else { scoreColor = '#ef4444'; scoreLabel = 'Critical'; }

        // ── Update DOM ────────────────────────────────────────────────────────
        document.getElementById('privacy-score-value').textContent = privacyScore;
        document.getElementById('privacy-score-value').style.color = scoreColor;
        document.getElementById('privacy-score-bar').style.width = `${privacyScore}%`;
        document.getElementById('privacy-score-bar').style.background = scoreColor;
        document.getElementById('privacy-score-bar').style.boxShadow = `0 0 12px ${scoreColor}`;
        document.getElementById('privacy-icon').style.color = scoreColor;

        const privacyWarnBox = document.getElementById('privacy-warnings');
        privacyWarnBox.innerHTML = '';

        privacyWarnings.forEach(pw => {
            privacyWarnBox.innerHTML += `
                <div style="display:flex;align-items:flex-start;gap:0.5rem;color:${pw.color};margin-bottom:2px;">
                    <i data-lucide="${pw.icon}" style="width:14px;height:14px;flex-shrink:0;margin-top:2px;"></i>
                    <span><strong style="font-size:0.7rem;letter-spacing:0.05em;opacity:0.7;">[${pw.badge}]</strong> ${pw.text}</span>
                </div>`;
        });

        if (privacyGood.length > 0 && privacyWarnings.length === 0) {
            privacyWarnBox.innerHTML = `<div style="color:var(--neon-green);"><i data-lucide="shield-check" style="width:14px;height:14px;vertical-align:middle;"></i> ${scoreLabel}: No privacy leaks detected in this transaction.</div>`;
        } else if (privacyGood.length > 0) {
            privacyGood.forEach(g => {
                privacyWarnBox.innerHTML += `<div style="color:#6ee7b7;font-size:0.82rem;margin-top:2px;"><i data-lucide="check" style="width:12px;height:12px;vertical-align:middle;"></i> ${g}</div>`;
            });
        }

        // Score label under the number
        document.getElementById('privacy-score-value').title = scoreLabel;
        lucide.createIcons();

        // Inputs
        const inList = document.getElementById('inputs-list');
        inList.innerHTML = '';
        document.getElementById('in-count').textContent = data.selected_inputs.length;
        data.selected_inputs.forEach(inp => {
            const card = document.createElement('div');
            card.className = 'io-card';
            card.innerHTML = `
                <div class="io-header">
                    <span class="badge">${inp.script_type || 'UNKNOWN'}</span>
                    <span class="io-value">${inp.value_sats.toLocaleString()} sats</span>
                </div>
                <div class="io-address">${inp.address || 'No address parsed'}</div>
                <div class="io-script" title="TXID: ${inp.txid}:${inp.vout}">${inp.txid.substring(0, 24)}...:${inp.vout}</div>
            `;
            inList.appendChild(card);
        });

        // Outputs
        const outList = document.getElementById('outputs-list');
        outList.innerHTML = '';
        document.getElementById('out-count').textContent = data.outputs.length;
        data.outputs.forEach(out => {
            const card = document.createElement('div');
            card.className = `io-card ${out.is_change ? 'change-output' : ''}`;
            card.innerHTML = `
                <div class="io-header">
                    <div>
                        <span class="badge">${out.script_type || 'UNKNOWN'}</span>
                        ${out.is_change ? '<span class="badge change-badge" style="margin-left:5px;">CHANGE</span>' : '<span class="badge" style="background:#0ea5e9; color:#fff; margin-left:5px;">PAYMENT</span>'}
                    </div>
                    <span class="io-value">${out.value_sats.toLocaleString()} sats</span>
                </div>
                <div class="io-address">${out.address || 'No address parsed'}</div>
                <div class="io-script" title="Script Hex">${out.script_pubkey_hex || 'MISSING'}</div>
            `;
            outList.appendChild(card);
        });

        renderValueFlow(data);

        // Balance Summary table
        const changeVal = data.change_value || 0;
        const unusedVal = data.total_unused_value || 0;
        const unusedCount = (data.unused_utxos || []).length;
        const changeCount = changeVal > 0 ? 1 : 0;
        const balTotalCount = changeCount + unusedCount;

        const payments = (data.outputs || []).filter(o => !o.is_change);
        const totalPayments = payments.reduce((s, o) => s + o.value_sats, 0);
        const oldBalance = data.selected_inputs.reduce((s, i) => s + i.value_sats, 0);

        // Old balance (opening, no sign)
        document.getElementById('bal-inputs-count').textContent = data.selected_inputs.length;
        document.getElementById('bal-old-balance').textContent = oldBalance.toLocaleString();

        // Deductions: plain count, prefixed value
        document.getElementById('bal-payments-count').textContent = payments.length;
        document.getElementById('bal-payments').textContent = `− ${totalPayments.toLocaleString()}`;

        document.getElementById('bal-fee').textContent = `− ${(data.fee_sats || 0).toLocaleString()}`;

        // Additions: plain count, prefixed value
        document.getElementById('bal-change-count').textContent = changeCount;
        document.getElementById('bal-change').textContent = changeVal > 0 ? `+ ${changeVal.toLocaleString()}` : '0';

        document.getElementById('bal-unused-count').textContent = unusedCount;
        document.getElementById('bal-unused').textContent = unusedVal > 0 ? `+ ${unusedVal.toLocaleString()}` : '0';

        // Total: plain count, = prefixed value
        document.getElementById('bal-total-count').textContent = balTotalCount;
        document.getElementById('bal-total').textContent = `= ${(changeVal + unusedVal).toLocaleString()}`;

        // ── Watch-Only Descriptor Export ──────────────────────────────────────
        // Collect all unique addresses across inputs, outputs, change.
        const descAddresses = new Map(); // address → label
        (data.selected_inputs || []).forEach((inp, i) => {
            if (inp.address) descAddresses.set(inp.address, `Input ${i} (${inp.script_type || 'unknown'})`);
        });
        (data.outputs || []).forEach((out) => {
            if (out.address) {
                const label = out.is_change
                    ? `Change output (${out.script_type || 'unknown'})`
                    : `Payment output ${out.n} (${out.script_type || 'unknown'})`;
                descAddresses.set(out.address, label);
            }
        });

        const descLines = [];
        const unsupportedDesc = [];
        descAddresses.forEach((label, addr) => {
            const desc = makeAddrDescriptor(addr);
            if (desc) {
                descLines.push(`# ${label}\n${desc}`);
            } else {
                unsupportedDesc.push(addr);
            }
        });

        const descBox = document.getElementById('descriptors-output');
        const descNote = document.getElementById('descriptors-note');
        if (descBox) {
            descBox.value = descLines.join('\n\n');
        }
        if (descNote && unsupportedDesc.length > 0) {
            descNote.textContent = `⚠ ${unsupportedDesc.length} address(es) could not be encoded (unsupported characters).`;
            descNote.style.color = '#f97316';
        } else if (descNote) {
            descNote.textContent = `${descLines.length} descriptor(s) generated.`;
            descNote.style.color = '#6ee7b7';
        }

        lucide.createIcons();
    }

    function renderValueFlow(data) {
        const container = document.getElementById('value-flow');
        container.innerHTML = '';

        const width = container.clientWidth || 800;
        const outLen = data.outputs.length;
        const inLen = data.selected_inputs.length;
        // Increase base spacing from 65/60 to 95, base padding to 150
        const height = Math.max(400, Math.max(outLen + 1, inLen) * 95 + 150);

        const svg = d3.select("#value-flow")
            .append("svg")
            .attr("width", width)
            .attr("height", height);

        const cx = width / 2;
        const cy = height / 2;

        const totalIn = data.selected_inputs.reduce((acc, i) => acc + i.value_sats, 0);

        // Center the spread
        let outYStart = Math.max(75, cy - (((outLen + 1) * 95) / 2));
        let inYStart = Math.max(75, cy - ((inLen * 95) / 2));

        const nodes = [];
        data.selected_inputs.forEach((inp, idx) => {
            nodes.push({
                id: `in-${idx}`,
                x: cx - 250,
                // Center single inputs, otherwise spread them
                y: inLen === 1 ? cy : inYStart + (idx * 95),
                label: "Input",
                val: inp.value_sats,
                address: inp.address,
                color: "#f43f5e"
            });
        });

        const txNode = { id: "tx", x: cx, y: cy, label: "Tx Engine", val: null, color: "#eab308" };
        nodes.push(txNode);

        let outNodes = [];
        data.outputs.forEach((out, idx) => {
            outNodes.push({
                id: `out-${idx}`,
                x: cx + 250,
                y: outYStart + (idx * 95),
                label: out.is_change ? 'Change' : 'Payment',
                val: out.value_sats,
                address: out.address,
                color: out.is_change ? '#f97316' : '#10b981'
            });
        });

        outNodes.push({
            id: "fee",
            x: cx + 250,
            y: outYStart + (outNodes.length * 95),
            label: "Fee",
            val: data.fee_sats,
            color: "#eab308"
        });

        nodes.push(...outNodes);

        const links = [];
        data.selected_inputs.forEach((inp, idx) => {
            links.push({ source: nodes[idx], target: txNode, val: inp.value_sats, color: "#f43f5e" });
        });

        outNodes.forEach(outTarget => {
            links.push({
                source: txNode,
                target: outTarget,
                val: outTarget.val,
                color: outTarget.color
            });
        });

        const maxVal = totalIn;
        const strokeScale = d3.scaleLinear().domain([0, maxVal]).range([2, 32]);

        const linkGen = d3.linkHorizontal()
            .x(d => d.x)
            .y(d => d.y);

        svg.selectAll(".link")
            .data(links)
            .enter().append("path")
            .attr("class", "link")
            .attr("d", linkGen)
            .attr("stroke", d => d.color)
            .attr("stroke-width", d => strokeScale(d.val))
            .attr("fill", "none")
            .attr("stroke-opacity", 0.4);

        const nodeGroups = svg.selectAll(".node")
            .data(nodes)
            .enter().append("g")
            .attr("class", "node")
            .attr("transform", d => `translate(${d.x},${d.y})`);

        nodeGroups.append("circle")
            .attr("r", 12)
            .attr("fill", "#1e293b")
            .attr("stroke", d => d.color)
            .attr("stroke-width", 3);

        nodeGroups.append("text")
            .attr("dy", -20)
            .attr("text-anchor", "middle")
            .attr("fill", "#e2e8f0")
            .style("font-size", "14px")
            .style("font-family", "monospace")
            .text(d => d.label);

        nodeGroups.filter(d => d.val !== null).append("text")
            .attr("dy", 25)
            .attr("text-anchor", "middle")
            .attr("fill", d => d.color)
            .style("font-size", "12px")
            .style("font-family", "monospace")
            .text(d => `${d.val.toLocaleString()} sats`);

        nodeGroups.filter(d => d.address).append("text")
            .attr("dy", 40)
            .attr("text-anchor", "middle")
            .attr("fill", "#94a3b8")
            .style("font-size", "10px")
            .style("font-family", "monospace")
            .text(d => d.address.length > 20 ? d.address.substring(0, 10) + "..." + d.address.slice(-8) : d.address);
    }
});
