#!/usr/bin/env python3
"""Checks that the relay for calls answers and requires a password.

It does not make a call: only a call shows that the relay carries sound.
"""
import argparse
import os
import socket
import ssl
import struct
import sys
import time

SECONDS = 5  # for each way to the relay

# STUN and TURN: RFC 8489 and RFC 8656
COOKIE = 0x2112A442
BINDING, BINDING_SUCCESS = 0x0001, 0x0101
ALLOCATE, ALLOCATE_ERROR = 0x0003, 0x0113
ERROR_CODE, REALM, NONCE, REQUESTED_TRANSPORT, XOR_MAPPED_ADDRESS = 0x0009, 0x0014, 0x0015, 0x0019, 0x0020
UDP = struct.pack("!HHB3x", REQUESTED_TRANSPORT, 4, 17)


class Failure(Exception):
    pass


def address_of(name):
    try:
        return {found[4][0] for found in socket.getaddrinfo(name, 443, socket.AF_INET, socket.SOCK_STREAM)}
    except socket.gaierror:
        return set()


def same_address(name, turn):
    website, relay = address_of(name), address_of(turn)
    if not website:
        raise Failure(f"Cannot find {name}.\nAdd a DNS A record for it, wait for DNS to update and try again.")
    if not relay:
        raise Failure(f"Cannot find {turn}.\nAdd a DNS A record for {turn} pointing to the same\n"
                      f"IPv4 address as {name}. Wait for DNS to update and try again.")
    if len(website) > 1 or website != relay:
        raise Failure(f"{name} points to {', '.join(sorted(website))}, but {turn} points to {', '.join(sorted(relay))}.\n"
                      "Both need one DNS A record with the address of the server.")
    return website.pop()


def exchange(ask, kind, body=b""):
    """Sends one request. Returns the kind of the answer and its attributes."""
    transaction = os.urandom(12)
    answer = ask(struct.pack("!HHI", kind, len(body), COOKIE) + transaction + body)
    if len(answer) < 20:
        raise Failure("the answer is not from a relay")
    found, length, cookie = struct.unpack("!HHI", answer[:8])
    if cookie != COOKIE or answer[8:20] != transaction or len(answer) != 20 + length:
        raise Failure("the answer is not from a relay")
    attributes, rest = {}, answer[20:]
    while len(rest) >= 4:
        name, size = struct.unpack("!HH", rest[:4])
        if len(rest) < 4 + size:
            raise Failure("the answer is incomplete")
        attributes.setdefault(name, rest[4:4 + size])
        rest = rest[4 + (size + 3) // 4 * 4:]
    return found, attributes


def requires_password(ask):
    kind, attributes = exchange(ask, BINDING)
    if kind != BINDING_SUCCESS or not attributes.get(XOR_MAPPED_ADDRESS):
        raise Failure("it does not tell a browser its address")
    kind, attributes = exchange(ask, ALLOCATE, UDP)
    code = attributes.get(ERROR_CODE, b"")
    refused = kind == ALLOCATE_ERROR and len(code) >= 4 and code[2] * 100 + code[3] == 401
    if not refused or not attributes.get(REALM) or not attributes.get(NONCE):
        raise Failure("it does not ask for a password")


def left(end):
    seconds = end - time.monotonic()
    if seconds <= 0:
        raise TimeoutError("nobody answers")
    return seconds


def over_tls(address, turn, authority):
    end = time.monotonic() + SECONDS
    context = ssl.create_default_context(cafile=authority)
    with socket.create_connection((address, 443), SECONDS) as plain, context.wrap_socket(plain, server_hostname=turn) as line:
        def read(size):
            found = b""
            while len(found) < size:
                line.settimeout(left(end))
                part = line.recv(size - len(found))
                if not part:
                    raise Failure("the connection was closed without an answer")
                found += part
            return found

        def ask(request):
            line.sendall(request)
            head = read(20)
            return head + read(struct.unpack("!H", head[2:4])[0])

        requires_password(ask)


def over_udp(address):
    end = time.monotonic() + SECONDS
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as line:
        line.connect((address, 443))

        def ask(request):
            while True:  # a packet can get lost, so it is sent again every second
                line.send(request)
                again = time.monotonic() + 1
                while (wait := min(again - time.monotonic(), left(end))) > 0:
                    line.settimeout(wait)
                    try:
                        answer = line.recv(2048)
                    except TimeoutError:
                        break
                    if answer[8:20] == request[8:20]:  # not a late answer to an earlier request
                        return answer

        requires_password(ask)


def main():
    options = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    options.add_argument("name", help="the name in DOMAIN, for example call.example.org")
    options.add_argument("--address", help="ask this address instead of the one in DNS")
    options.add_argument("--authority", metavar="FILE", help="trust the certificates of this authority instead of the public ones")
    options = options.parse_args()
    turn = "turn." + options.name

    address = options.address
    if not address:
        try:
            address = same_address(options.name, turn)
        except Failure as failure:
            sys.exit(str(failure))
        print(f"OK  Both names point to {address}.")

    failed = False
    for route, check in (
        ("TURN over TLS answers on TCP 443", lambda: over_tls(address, turn, options.authority)),
        ("TURN over UDP answers on UDP 443", lambda: over_udp(address)),
    ):
        try:
            check()
            print(f"OK  {route} and requires a password.")
        except (Failure, OSError) as problem:
            failed = True
            print(f"FAILED  {route.replace(' answers', '')}: {problem}", file=sys.stderr)
    sys.exit(failed)


if __name__ == "__main__":
    main()
