# Echo server for the real hop test. Run it on the SECOND device (phone with Pythonista, or a second computer) on your own network.
# It only answers with dummy zero bytes. It never sees card data, and it stores nothing.
#
# Protocol (one TCP connection, many requests):
#   request = 2 bytes request length + 2 bytes reply length (big-endian), then that many dummy bytes
#   reply   = the asked number of dummy zero bytes
# Stop it with Ctrl+C (computer) or the stop button (Pythonista). Keep the screen on and the app open on a phone.

import socket

PORT = 5001

try:
    import console
    console.set_idle_timer_disabled(True)          # Pythonista: keep the screen on
except ImportError:
    pass


def read_exactly(connection, how_many):
    data = b""
    while len(data) < how_many:
        chunk = connection.recv(how_many - len(data))
        if not chunk:
            return None                            # the other side closed the connection
        data += chunk
    return data


def my_local_address():
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("10.255.255.255", 1))       # UDP connect sends nothing; it only picks the network interface
        return probe.getsockname()[0]
    except OSError:
        return "unknown"
    finally:
        probe.close()


server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
server.bind(("0.0.0.0", PORT))
server.listen(1)
print("Echo server is running. Use this address on the laptop:", my_local_address(), "port", PORT)

while True:
    connection, client = server.accept()
    connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)   # no waiting to bundle small packets
    print("connected:", client[0])
    requests_answered = 0
    while True:
        header = read_exactly(connection, 4)
        if header is None:
            break
        request_length = int.from_bytes(header[0:2], "big")
        reply_length = int.from_bytes(header[2:4], "big")
        if request_length > 0 and read_exactly(connection, request_length) is None:
            break
        connection.sendall(bytes(reply_length))    # dummy zero bytes
        requests_answered += 1
    connection.close()
    print("closed after", requests_answered, "requests")
