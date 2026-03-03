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
