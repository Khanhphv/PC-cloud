"use strict";

const $ = (id) => document.getElementById(id);

async function request(path, method = "GET", body) {
    if (!window.isSecureContext) {
        throw new Error("Mở trang quản trị qua HTTPS.");
    }
    const response = await fetch(path, {
        method,
        headers: {
            Authorization: "Bearer " + $("token").value,
            "Content-Type": "application/json"
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error"
    });
    if (!response.ok) {
        throw new Error((await response.text()).trim() || "HTTP " + response.status);
    }
    return response;
}

async function showResult(action) {
    $("status").textContent = "Đang tải…";
    try {
        await action();
        $("status").textContent = "Đã tải trạng thái.";
    } catch (error) {
        $("status").textContent = error.message;
    }
}

const jobStatus = {
    queued: "Đã xếp hàng",
    waiting: "Đang chờ máy rảnh",
    installing: "Đang cài",
    installed: "Đã cài",
    failed: "Cập nhật lỗi",
    cancelled: "Đã hủy theo chính sách"
};

async function refresh() {
    const [client, agent, hosts] = await Promise.all([
        request("/api/public/updates/client").then((response) => response.json()),
        request("/api/public/updates/agent").then((response) => response.json()),
        request("/api/admin/agents/updates").then((response) => response.json())
    ]);
    for (const [component, release] of Object.entries({client, agent})) {
        $(component).value = release.minimum;
        $("latest-" + component).textContent = release.catalog_error ? "Nguồn phát hành lỗi" :
            release.version ? "Bản mới nhất " + release.version : "Chưa có gói";
        $("save-" + component).disabled = false;
    }
    $("hosts").replaceChildren();
    for (const host of hosts) {
        const row = $("hosts").insertRow();
        row.insertCell().textContent = host.hostname || host.id;
        row.insertCell().textContent = host.online ? "Online" : "Offline";
        row.insertCell().textContent = host.version;
        row.insertCell().textContent = [
            jobStatus[host.status], host.target, host.detail,
            !host.can_update ? "Cần cài trình cập nhật một lần" : ""
        ].filter(Boolean).join(" · ");
        const actions = row.insertCell();
        for (const immediate of [false, true]) {
            const button = document.createElement("button");
            button.type = "button";
            button.disabled = !host.can_update || !agent.version || host.version === agent.version ||
                host.status === "installing";
            button.textContent = immediate ? "Cập nhật ngay" : "Cập nhật agent";
            button.onclick = () => {
                if (immediate && !window.confirm("Cập nhật ngay có thể làm gián đoạn phiên đang chạy. Tiếp tục?")) {
                    return;
                }
                showResult(async () => {
                    await request("/api/admin/agents/" + encodeURIComponent(host.id) + "/update", "POST", {immediate});
                    await refresh();
                });
            };
            actions.append(button, " ");
        }
    }
}

$("refresh").onclick = () => showResult(refresh);
for (const component of ["client", "agent"]) {
    $("save-" + component).onclick = () => showResult(async () => {
        await request("/api/admin/updates/" + component + "/policy", "PUT", {minimum: $(component).value.trim()});
        await refresh();
    });
}
