# Step 1 of the real hop test: measure the network hop ALONE (no card, no ESP32).
# It sends dummy packets to echo_server.py on the second device and times every round trip.
# The packets are as long as the real commands and answers (dummy zero bytes, never card data).
# Run on the laptop:  python collection/measure_hop.py
# Saves data/hop_measurements/hop_<label>_<time>.csv and a plot.
#
# Internet mode (added 10 Nov 2026, fixed the same day, trial log Appendix AY.7): no echo server needed. It opens ONE
# connection to a public website (name lookup, TCP and TLS all done once, before the timer starts) and keeps it open, then
# times small HEAD requests over that same connection, one after the other. A real relay also keeps one connection open,
# and keeping one connection keeps one network "flow": Pelsser et al. (IMC 2013) showed that delay and jitter change from
# flow to flow, so a new connection for every probe can show more jitter than a relay would see.
# No card data is sent: only a HEAD request for one light page. The time includes the server's own small work on it.
# The first version (new connection + name lookup inside the timer for every probe) is kept only for the record: its files
# are hop_internet_<network>_<server>_<time>.csv; the fixed version saves hop_internet_keepalive_<network>_<server>_<time>.csv.

import os
import socket
import time
from datetime import datetime
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

PORT = 5001
# (command length, answer length) in bytes, like SELECT PPSE and SELECT AID on the cards (PPSE: 20 and about 60, AID: 12 and about 80)
PACKET_SIZES = [(20, 60), (12, 80)]

internet_mode = input("Internet mode (time requests to a public website over one open connection, no echo server)? [n]: ").strip().lower() == "y"
server_address = input("Public website name, for example www.google.com: " if internet_mode else "Address of the echo server (the IP the server printed): ").strip()
label = input("Name of this network, for example home_wifi or mobile_data: ").strip().lower().replace(" ", "_")
if internet_mode:
    label = "internet_keepalive_" + label + "_" + server_address.replace(".", "-")
    # a light page keeps the server's own work small, so the time is mostly network (www.google.com/generate_204 answers
    # in about the connect time; a home page can add 200 ms of server work). For other sites try /favicon.ico or /robots.txt
    page = input("Page to request [/generate_204 for www.google.com, otherwise /favicon.ico]: ").strip() or ("/generate_204" if "google" in server_address else "/favicon.ico")
round_trips = int(input("Round trips to measure [1000]: ").strip() or "1000")
gap_ms = float(input("Pause between round trips in ms [60] (about the pace of the real sessions): ").strip() or "60")

if internet_mode:
    import http.client

    def open_connection():
        # name lookup, TCP and TLS happen here, outside the timer
        website = http.client.HTTPSConnection(server_address, timeout=5)
        website.connect()
        website.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        return website

    website = open_connection()
    rows = []
    reconnects = 0
    for index in range(round_trips):
        start_ns = time.perf_counter_ns()
        try:
            website.request("HEAD", page, headers={"Connection": "keep-alive"})
            answer = website.getresponse()
            answer.read()
            rtt_us = (time.perf_counter_ns() - start_ns) // 1000
            if answer.will_close:   # the website wants to close: open a new connection before the next request
                website.close()
                website = open_connection()
                reconnects += 1
        except (OSError, http.client.HTTPException):
            rtt_us = None   # no answer in 5 s or the connection broke: kept as a gap, not dropped silently
            website.close()
            website = open_connection()
            reconnects += 1
        rows.append({"index": index, "request_len": 0, "reply_len": 0, "rtt_us": rtt_us})
        time.sleep(gap_ms / 1000.0)
        if (index + 1) % 200 == 0:
            print(f"   {index + 1} of {round_trips}")
    website.close()
    print(f"new connections the website forced during the run: {reconnects} (a few is normal; many means the jitter is still per-connection)")
else:
    connection = socket.create_connection((server_address, PORT), timeout=5)
    connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)


def read_exactly(how_many):
    data = b""
    while len(data) < how_many:
        chunk = connection.recv(how_many - len(data))
        if not chunk:
            raise SystemExit("The server closed the connection.")
        data += chunk
    return data


if not internet_mode:
    rows = []
    for index in range(round_trips):
        request_length, reply_length = PACKET_SIZES[index % len(PACKET_SIZES)]
        packet = request_length.to_bytes(2, "big") + reply_length.to_bytes(2, "big") + bytes(request_length)

        start_ns = time.perf_counter_ns()
        connection.sendall(packet)
        read_exactly(reply_length)
        rtt_us = (time.perf_counter_ns() - start_ns) // 1000

        rows.append({"index": index, "request_len": request_length, "reply_len": reply_length, "rtt_us": rtt_us})
        time.sleep(gap_ms / 1000.0)                      # the real sessions have a pause between commands (card and USB time)
        if (index + 1) % 200 == 0:
            print(f"   {index + 1} of {round_trips}  last {rtt_us / 1000:.2f} ms")
    connection.close()

hop_table = pd.DataFrame(rows)
hop_table["network"] = label
time_stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
output_folder = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "hop_measurements")
os.makedirs(output_folder, exist_ok=True)
path = os.path.join(output_folder, f"hop_{label}_{time_stamp}.csv")
hop_table.to_csv(path, index=False)

rtt_ms = hop_table["rtt_us"].astype(float) / 1000.0
print(f"round trips with no answer in 5 s: {rtt_ms.isna().sum()}")
rtt_ms = rtt_ms.dropna()
median_ms = rtt_ms.median()
print("\nSaved", path)
print(f"round trips: {len(rtt_ms)} | median {median_ms:.2f} ms | mean {rtt_ms.mean():.2f} ms | std {rtt_ms.std():.2f} ms")
print(f"min {rtt_ms.min():.2f} | 5% {rtt_ms.quantile(0.05):.2f} | 95% {rtt_ms.quantile(0.95):.2f} | 99% {rtt_ms.quantile(0.99):.2f} | max {rtt_ms.max():.2f} ms")
print(f"noise of the hop (MAD x 1.4826): {1.4826 * (rtt_ms - median_ms).abs().median():.2f} ms | share above twice the median: {100 * (rtt_ms > 2 * median_ms).mean():.1f} %")

figure, axes = plt.subplots(1, 2, figsize=(12, 4))
axes[0].plot(rtt_ms.values, ".", markersize=3)
axes[0].set_xlabel("round trip (time order)")
axes[0].set_ylabel("rtt_ms")
axes[0].set_title("Hop time over the measurement")
axes[1].hist(rtt_ms, bins=60)
axes[1].set_xlabel("rtt_ms")
axes[1].set_ylabel("count")
axes[1].set_title(f"{label}: median {median_ms:.2f} ms")
plt.tight_layout()
plt.savefig(path.replace(".csv", ".png"))
print("Saved", path.replace(".csv", ".png"))
