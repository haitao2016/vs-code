/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { ILLMProviderConfig } from './llmTypes.js';

// [AI Editor] Embedding provider interface

/**
 * A vector embedding produced by an {@link IEmbeddingProvider}.
 *
 * Embeddings are dense floating-point vectors that capture the semantic
 * meaning of a piece of text. They are used by the indexing system to
 * support semantic code search over the workspace.
 */
export type EmbeddingVector = number[];

/**
 * Metadata associated with a stored embedding entry.
 */
export interface IEmbeddingEntry {
	readonly id: string;
	readonly filePath: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly text: string;
	readonly language: string;
	readonly embedding: EmbeddingVector;
}

/**
 * Describes the capabilities and identity of an embedding model.
 */
export interface IEmbeddingModel {
	readonly id: string;
	readonly name: string;
	readonly provider: string;
	readonly dimensions: number;
	readonly maxInputTokens: number;
}

/**
 * Provider of vector embeddings for text. Embedding providers are the
 * semantic-search equivalent of {@link ILLMProvider}: they turn text into
 * fixed-size vectors that can be compared by cosine similarity.
 *
 * Implementations typically wrap a remote HTTP API (OpenAI, Cohere, …) or
 * a local ONNX/TFJS model. They are registered through an
 * {@link IEmbeddingProviderFactory} and instantiated on demand by the index
 * manager.
 */
export interface IEmbeddingProvider {
	readonly id: string;
	readonly displayName: string;
	readonly models: readonly IEmbeddingModel[];

	/**
	 * Embed a single piece of text.
	 */
	embed(text: string, model: string, token: CancellationToken): Promise<EmbeddingVector>;

	/**
	 * Embed a batch of texts. Implementations should prefer a single network
	 * round-trip when the backing API supports batching.
	 */
	embedBatch(texts: string[], model: string, token: CancellationToken): Promise<EmbeddingVector[]>;

	/**
	 * Count tokens for the given text using the provider's tokenizer.
	 */
	countTokens(text: string, model: string): number;

	/**
	 * Test connectivity to the provider.
	 */
	testConnection(token: CancellationToken): Promise<boolean>;

	/**
	 * Whether this provider is configured and ready to use.
	 */
	isConfigured(): boolean;
}

/**
 * A factory that creates {@link IEmbeddingProvider} instances from a
 * configuration object. Mirrors the {@link ILLMProviderFactory} pattern so
 * embedding providers can be discovered and registered in a uniform way.
 */
export interface IEmbeddingProviderFactory {
	readonly type: string;
	create(config: ILLMProviderConfig): IEmbeddingProvider;
}

/**
 * Registry of embedding provider factories keyed by their `type` identifier.
 * The index manager looks up a factory here when it needs to create a
 * concrete provider instance.
 */
export const EMBEDDING_PROVIDER_FACTORIES: Map<string, IEmbeddingProviderFactory> = new Map();

/**
 * Register an embedding provider factory. Intended to be called from a
 * side-effect module (e.g. `node/embeddingProviders/index.ts`) that imports
 * the implementations of supported providers.
 */
export function registerEmbeddingFactory(factory: IEmbeddingProviderFactory): void {
	EMBEDDING_PROVIDER_FACTORIES.set(factory.type, factory);
}

/**
 * Default embedding dimensions used as a fallback when a provider does not
 * advertise a concrete model.
 */
export const DEFAULT_EMBEDDING_DIMENSIONS = 1536;
