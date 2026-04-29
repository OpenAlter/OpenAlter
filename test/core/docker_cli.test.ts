// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:child_process")>();
    return { ...actual, spawn: spawnMock };
});

import { listContainersByImage, removeContainer } from "../../src/core/docker_cli.js";

interface FakeProc extends EventEmitter {
    stdout: EventEmitter;
}

function makeFakeProc(): FakeProc {
    const proc = new EventEmitter() as FakeProc;
    proc.stdout = new EventEmitter();
    return proc;
}

beforeEach(() => {
    spawnMock.mockReset();
});

describe("listContainersByImage", () => {
    it("calls docker with correct arguments for image filter", async () => {
        const proc = makeFakeProc();
        spawnMock.mockReturnValue(proc);

        const promise = listContainersByImage("openalter-scraper:latest");
        proc.emit("close", 0);
        await promise;

        expect(spawnMock).toHaveBeenCalledWith(
            "docker",
            [
                "ps",
                "--all",
                "--filter",
                "ancestor=openalter-scraper:latest",
                "--format",
                "{{.Names}}",
            ],
            { stdio: ["ignore", "pipe", "pipe"] },
        );
    });

    it("parses stdout into trimmed names, dropping empty lines", async () => {
        const proc = makeFakeProc();
        spawnMock.mockReturnValue(proc);

        const promise = listContainersByImage("img");
        proc.stdout.emit("data", Buffer.from("openalter-scraper-123\n"));
        proc.stdout.emit("data", Buffer.from("eloquent_hellman\n\n"));
        proc.stdout.emit("data", Buffer.from("  openalter-reauth-456  \n"));
        proc.emit("close", 0);

        await expect(promise).resolves.toEqual([
            "openalter-scraper-123",
            "eloquent_hellman",
            "openalter-reauth-456",
        ]);
    });

    it("returns [] when docker exits with non-zero code", async () => {
        const proc = makeFakeProc();
        spawnMock.mockReturnValue(proc);

        const promise = listContainersByImage("img");
        proc.stdout.emit("data", Buffer.from("would-have-been-a-name\n"));
        proc.emit("close", 1);

        await expect(promise).resolves.toEqual([]);
    });

    it("returns [] when spawn emits 'error' (e.g. docker not installed)", async () => {
        const proc = makeFakeProc();
        spawnMock.mockReturnValue(proc);

        const promise = listContainersByImage("img");
        proc.emit("error", Object.assign(new Error("ENOENT"), { code: "ENOENT" }));

        await expect(promise).resolves.toEqual([]);
    });

    it("returns [] when spawn throws synchronously", async () => {
        spawnMock.mockImplementation(() => {
            throw new Error("spawn failed");
        });

        await expect(listContainersByImage("img")).resolves.toEqual([]);
    });
});

describe("removeContainer", () => {
    it("calls docker rm --force with the container name", async () => {
        const proc = makeFakeProc();
        spawnMock.mockReturnValue(proc);

        const promise = removeContainer("openalter-scraper-123");
        proc.emit("close", 0);
        await promise;

        expect(spawnMock).toHaveBeenCalledWith(
            "docker",
            ["rm", "--force", "openalter-scraper-123"],
            { stdio: ["ignore", "ignore", "ignore"] },
        );
    });

    it("resolves silently regardless of exit code (idempotent)", async () => {
        const proc = makeFakeProc();
        spawnMock.mockReturnValue(proc);

        const promise = removeContainer("already-gone");
        proc.emit("close", 1);

        await expect(promise).resolves.toBeUndefined();
    });

    it("resolves silently when spawn emits 'error'", async () => {
        const proc = makeFakeProc();
        spawnMock.mockReturnValue(proc);

        const promise = removeContainer("name");
        proc.emit("error", new Error("daemon unreachable"));

        await expect(promise).resolves.toBeUndefined();
    });

    it("resolves silently when spawn throws synchronously", async () => {
        spawnMock.mockImplementation(() => {
            throw new Error("spawn failed");
        });

        await expect(removeContainer("name")).resolves.toBeUndefined();
    });
});
