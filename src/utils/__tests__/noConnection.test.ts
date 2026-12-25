import { describe, expect, test } from "vitest";
import { isNoConnectionError } from "../noConnection";

describe("isNoConnectionError on a phone", () => {
    // Obsidian for Android gives the Java exception's name and text, Obsidian
    // for iOS the system's sentence.
    test.each([
        'Request Failed. UnknownHostException Unable to resolve host "api.openai.com": No address associated with hostname',
        "Request Failed. ConnectException Failed to connect to /192.168.0.9:1234",
        "Request Failed. NoRouteToHostException No route to host",
        "Request failed. The Internet connection appears to be offline.",
        "Request failed. A server with the specified hostname could not be found.",
        "Request failed. Could not connect to the server.",
    ])("%s", (message) => {
        expect(isNoConnectionError(new Error(message))).toBe(true);
    });

    test.each([
        ["a server that answered", "Request failed, status 503"],
        ["a certificate on Android", "Request Failed. SSLHandshakeException Chain validation failed"],
        ["a certificate on iOS", "Request failed. An SSL error has occurred and a secure connection to the server cannot be made."],
        // It can come back for the same request each time, so it must not
        // count as "try again when a server answers".
        ["a connection that dropped midway", "Request failed. The network connection was lost."],
        ["a stalled answer", "Request Failed. SocketTimeoutException timeout"],
        [
            "the same words in a server's answer",
            'Failed to generate embedding: 500. {"error":"Request failed. Could not connect to the server."}',
        ],
    ])("not %s", (_, message) => {
        expect(isNoConnectionError(new Error(message))).toBe(false);
    });
});
