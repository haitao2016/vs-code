// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';

// [AI Editor] Inline completion response cache (LRU with TTL)

/**
 * Maximum number of cached completion responses. When the limit is exceeded
 * the least-recently-used entry is evicted.
 */
const MAX_ENTRIES = 100;

/**
 * Time-to-live for cached entries in milliseconds. Entries older than this
 * are treated as misses and removed lazily on access.
 */
const TTL_MS = 5 * 60 * 1000; // 5 minutes

interface ICacheEntry {
	readonly value: string;
	readonly timestamp: number;
}

/**
 * A simple LRU cache for inline completion responses, keyed by a hash of the
 * (prefix, suffix, model) tuple. Uses a `Map` to preserve insertion order so
 * that the oldest entry can be evicted in O(1).
 */
export class CompletionCache extends Disposable {

	private readonly _map = new Map<string, ICacheEntry>();

	/**
	 * Build a stable cache key for the given completion context.
	 */
	static key(prefix: string, suffix: string, model: string): string {
		return `${hash(prefix)}::${hash(suffix)}::${model}`;
	}

	/**
	 * Look up a cached completion value. Returns `undefined` on a miss or when
	 * the entry has expired. Accessing an entry marks it as recently used.
	 */
	get(key: string): string | undefined {
		const entry = this._map.get(key);
		if (!entry) {
			return undefined;
		}
		if (Date.now() - entry.timestamp > TTL_MS) {
			// Expired — remove and report a miss.
			this._map.delete(key);
			return undefined;
		}
		// Move to the end of the Map so it becomes the most-recently-used.
		this._map.delete(key);
		this._map.set(key, entry);
		return entry.value;
	}

	/**
	 * Store a completion value in the cache, evicting the least-recently-used
	 * entry when the capacity is exceeded.
	 */
	set(key: string, value: string): void {
		// Remove any existing entry so re-insertion refreshes its order.
		this._map.delete(key);
		this._map.set(key, { value, timestamp: Date.now() });

		while (this._map.size > MAX_ENTRIES) {
			// The first key is the least-recently-used.
			const oldestKey = this._map.keys().next().value;
			if (oldestKey === undefined) {
				break;
			}
			this._map.delete(oldestKey);
		}
	}

	/**
	 * Whether a non-expired entry exists for the given key. Does not refresh
	 * the recency of the entry.
	 */
	has(key: string): boolean {
		const entry = this._map.get(key);
		if (!entry) {
			return false;
		}
		if (Date.now() - entry.timestamp > TTL_MS) {
			this._map.delete(key);
			return false;
		}
		return true;
	}

	/**
	 * Remove all cached entries.
	 */
	clear(): void {
		this._map.clear();
	}

	override dispose(): void {
		this._map.clear();
		super.dispose();
	}
}

/**
 * A small deterministic string hash (djb2 variant). Used only for cache key
 * derivation so we avoid pulling large dependencies; collisions degrade to
 * cache misses / overwrites and are not correctness-critical.
 */
function hash(value: string): string {
	let h = 5381;
	for (let i = 0; i < value.length; i++) {
		h = ((h << 5) + h) ^ value.charCodeAt(i);
	}
	// Unsigned 32-bit hex string.
	return (h >>> 0).toString(16);
}
