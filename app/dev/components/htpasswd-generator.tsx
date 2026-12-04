"use client";
import { copyToClipboard } from "@/common/utils";
import Breadcrumb from "@/components/Breadcrumbs/Breadcrumb";
import { useEffect, useState } from "react";
import { MdContentCopy } from "react-icons/md";
import crypto from "crypto";
import bcrypt from "bcryptjs";

enum Algorithm {
  APR1 = "APR1",
  BCRYPT = "BCRYPT",
  SHA256 = "SHA256",
  SHA512 = "SHA512",
  PLAIN = "PLAIN",
}

const algorithmDescriptions: Record<Algorithm, string> = {
  [Algorithm.APR1]: "APR1-MD5 - Apache compatible, recommended",
  [Algorithm.BCRYPT]: "bcrypt - Most secure",
  [Algorithm.SHA256]: "SHA-256 - Plain SHA-256",
  [Algorithm.SHA512]: "SHA-512 - Plain SHA-512",
  [Algorithm.PLAIN]: "Plain text - not recommended",
};

// Generate random salt (Web Crypto: works in the browser without Node polyfills)
const SALT_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789./";
function generateSalt(length: number = 8): string {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let salt = "";
  for (let i = 0; i < length; i++) {
    salt += SALT_CHARS[bytes[i] % SALT_CHARS.length]; // 64 chars: no modulo bias
  }
  return salt;
}

// Pure MD5 over bytes. The browser polyfill of Node's crypto (hash-base) rejects
// Uint8Array input and Buffer is not a browser global, so APR1 used to throw
// inside the effect and no htpasswd line was shown.
const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0
);
function md5(data: Uint8Array): Uint8Array {
  const len = data.length;
  const padded = new Uint8Array(((len + 8) >> 6) * 64 + 64);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, (len * 8) >>> 0, true);
  view.setUint32(padded.length - 4, Math.floor(len / 0x20000000), true);

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const m = new Uint32Array(16);
  for (let off = 0; off < padded.length; off += 64) {
    for (let j = 0; j < 16; j++) m[j] = view.getUint32(off + j * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const s = MD5_S[(i >> 4) * 4 + (i % 4)];
      const t = (a + f + MD5_K[i] + m[g]) >>> 0;
      a = d; d = c; c = b;
      b = (b + ((t << s) | (t >>> (32 - s)))) >>> 0;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  [a0, b0, c0, d0].forEach((v, i) => ov.setUint32(i * 4, v, true));
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// APR1-MD5 algorithm (Apache htpasswd compatible)
function apr1Md5(passwordStr: string, saltStr: string = generateSalt(8)): string {
  const enc = new TextEncoder();
  // UTF-8 bytes: the algorithm uses the byte length of the password
  const password = enc.encode(passwordStr);
  const salt = enc.encode(saltStr.slice(0, 8));
  const magic = enc.encode("$apr1$");

  const alt = md5(concatBytes(password, salt, password));
  const parts: Uint8Array[] = [password, magic, salt];
  for (let pl = password.length; pl > 0; pl -= 16) {
    parts.push(alt.subarray(0, pl > 16 ? 16 : pl));
  }
  for (let i = password.length; i !== 0; i >>= 1) {
    parts.push(i & 1 ? new Uint8Array([0]) : password.subarray(0, 1));
  }
  let final = md5(concatBytes(...parts));

  for (let i = 0; i < 1000; i++) {
    const p: Uint8Array[] = [];
    p.push(i & 1 ? password : final);
    if (i % 3) p.push(salt);
    if (i % 7) p.push(password);
    p.push(i & 1 ? final : password);
    final = md5(concatBytes(...p));
  }

  const itoa64 = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const to64 = (v: number, n: number): string => {
    let s = "";
    while (--n >= 0) {
      s += itoa64[v & 0x3f];
      v >>= 6;
    }
    return s;
  };

  let result = "";
  result += to64((final[0] << 16) | (final[6] << 8) | final[12], 4);
  result += to64((final[1] << 16) | (final[7] << 8) | final[13], 4);
  result += to64((final[2] << 16) | (final[8] << 8) | final[14], 4);
  result += to64((final[3] << 16) | (final[9] << 8) | final[15], 4);
  result += to64((final[4] << 16) | (final[10] << 8) | final[5], 4);
  result += to64(final[11], 2);

  return `$apr1$${saltStr.slice(0, 8)}$${result}`;
}

// bcrypt hash
function bcryptHash(password: string): string {
  const salt = bcrypt.genSaltSync(10);
  const hash = bcrypt.hashSync(password, salt);
  // Convert $2a$ or $2b$ to $2y$ for Apache compatibility
  return hash.replace(/^\$2[ab]\$/, "$2y$");
}

// SHA-256 plain hash with {SHA256} prefix
function sha256Plain(password: string): string {
  const hash = crypto.createHash("sha256").update(password).digest("base64");
  return `{SHA256}${hash}`;
}

// SHA-512 plain hash with {SHA512} prefix  
function sha512Plain(password: string): string {
  const hash = crypto.createHash("sha512").update(password).digest("base64");
  return `{SHA512}${hash}`;
}

export default function HttpBasicAuthenticationComponent() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [htpasswd, setHtpasswd] = useState("");
  const [sltAlgorithm, setSltAlgorithm] = useState<Algorithm>(Algorithm.APR1);
  const [nginxConfig, setNginxConfig] = useState("");

  const handleCopy = () => {
    copyToClipboard(htpasswd);
  };

  const handleCopyNginx = () => {
    copyToClipboard(nginxConfig);
  };

  useEffect(() => {
    if (!username || !password) {
      setHtpasswd("");
      setNginxConfig("");
      return;
    }
    // Debounce: bcrypt (cost 10) takes ~100ms and used to run on every keystroke
    const timer = setTimeout(() => {
      let hash = "";
      try {
      switch (sltAlgorithm) {
        case Algorithm.APR1:
          hash = apr1Md5(password);
          break;
        case Algorithm.BCRYPT:
          hash = bcryptHash(password);
          break;
        case Algorithm.SHA256:
          hash = sha256Plain(password);
          break;
        case Algorithm.SHA512:
          hash = sha512Plain(password);
          break;
        case Algorithm.PLAIN:
          hash = password;
          break;
      }
      } catch (e) {
        // Never leave the previous algorithm's hash on screen
        console.error(e);
        setHtpasswd("");
        setNginxConfig("");
        return;
      }
      setHtpasswd(`${username}:${hash}`);

      // Generate NGINX config example
      setNginxConfig(`# Add to your NGINX server block or location
auth_basic "Restricted Area";
auth_basic_user_file /etc/nginx/.htpasswd;`);
    }, 250);
    return () => clearTimeout(timer);
  }, [username, password, sltAlgorithm]);

  return (
    <>
      <Breadcrumb />
      <div className="max-w-4xl">
        <p className="mb-6 text-sm text-body dark:text-bodydark2">
          Generate htpasswd entries for NGINX basic authentication. The encoding runs in your browser - no credentials are sent to any server.
        </p>

        <div className="mt-4">
          <label
            className="text-sm font-semibold block mb-1"
            htmlFor="username"
          >
            Username
          </label>
          <input
            id="username"
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Enter username"
            className="w-full p-2 outline-none border rounded-lg border-bodydark dark:border-body dark:bg-body text-sm"
          />
        </div>

        <div className="mt-4">
          <label
            className="text-sm font-semibold block mb-1"
            htmlFor="password"
          >
            Password
          </label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter password"
            className="w-full p-2 outline-none border rounded-lg border-bodydark dark:border-body dark:bg-body text-sm"
          />
        </div>

        <div className="mt-4">
          <label
            className="text-sm font-semibold block mb-1"
            htmlFor="algorithm"
          >
            Hash Algorithm
          </label>
          <select
            id="algorithm"
            value={sltAlgorithm}
            onChange={(e) => setSltAlgorithm(e.target.value as Algorithm)}
            className="w-full p-2 outline-none border rounded-lg border-bodydark dark:border-body dark:bg-body text-sm"
          >
            {Object.values(Algorithm).map((algorithm) => (
              <option key={algorithm} value={algorithm}>
                {algorithmDescriptions[algorithm]}
              </option>
            ))}
          </select>
        </div>

        {htpasswd && (
          <>
            <div className="mt-6">
              <label className="text-sm font-semibold block mb-1">
                htpasswd Entry
              </label>
              <p className="text-xs text-bodydark dark:text-bodydark2 mb-2">
                Add this line to your .htpasswd file
              </p>
              <div className="flex">
                <input
                  type="text"
                  readOnly
                  value={htpasswd}
                  className="flex-1 p-2 outline-none border border-r-0 rounded-l-lg border-bodydark dark:border-body dark:bg-body font-mono text-sm"
                />
                <button
                  onClick={handleCopy}
                  className="bg-bodydark/10 dark:bg-body/20 border border-bodydark dark:border-body px-4 rounded-r-lg hover:bg-bodydark/20 dark:hover:bg-body/30 transition-colors"
                >
                  <MdContentCopy size={18} />
                </button>
              </div>
            </div>

            <div className="mt-6">
              <label className="text-sm font-semibold block mb-1">
                NGINX Configuration
              </label>
              <p className="text-xs text-bodydark dark:text-bodydark2 mb-2">
                Add this to your NGINX config
              </p>
              <div className="relative">
                <pre className="p-3 bg-boxdark dark:bg-body rounded-lg font-mono text-sm text-white dark:text-bodydark1 overflow-x-auto">
                  {nginxConfig}
                </pre>
                <button
                  onClick={handleCopyNginx}
                  className="absolute top-2 right-2 p-1 hover:bg-white/10 rounded"
                >
                  <MdContentCopy size={16} className="text-white" />
                </button>
              </div>
            </div>

            <div className="mt-6 p-4 bg-bodydark/10 dark:bg-body/20 rounded-lg">
              <h4 className="text-sm font-semibold mb-2">Setup Instructions</h4>
              <ol className="text-sm space-y-2 list-decimal list-inside">
                <li>Create the htpasswd file: <code className="bg-boxdark text-white px-1 rounded text-xs">sudo touch /etc/nginx/.htpasswd</code></li>
                <li>Add the generated line to the file</li>
                <li>Add the NGINX config to your server block</li>
                <li>Test and reload: <code className="bg-boxdark text-white px-1 rounded text-xs">sudo nginx -t && sudo nginx -s reload</code></li>
              </ol>
            </div>
          </>
        )}
      </div>
    </>
  );
}
