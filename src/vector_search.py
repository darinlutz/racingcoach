"""Ranks a few hundred texts by how close they are to a question, in memory. Standard library only: the site has nothing
to store or serve, so it doesn't need a vector database (ChromaDB was removed for its unfixed vulnerabilities)."""
import math

# OpenAI takes at most 2048 texts a request
BATCH = 500


def openai_embedder(client, model_name):
    """A function from texts to their embeddings, by an OpenAI client (or Ollama's, which speaks the same API)."""

    def embed(texts):
        vectors = []
        for start in range(0, len(texts), BATCH):
            data = client.embeddings.create(model=model_name, input=texts[start : start + BATCH]).data
            vectors.extend(item.embedding for item in sorted(data, key=lambda item: item.index))
        return vectors

    return embed


def _unit(vector):
    length = math.sqrt(sum(x * x for x in vector))
    return [x / length for x in vector] if length else list(vector)


class Collection:
    def __init__(self, documents, embed, metadatas=None):
        self.documents = list(documents)
        self.metadatas = list(metadatas) if metadatas else [{}] * len(self.documents)
        self._embed = embed
        self._vectors = [_unit(v) for v in embed(self.documents)] if self.documents else []
        if not len(self.documents) == len(self.metadatas) == len(self._vectors):
            raise ValueError("Every document needs one embedding and one metadata")

    def count(self):
        return len(self.documents)

    def closest(self, query, top_k):
        """The top_k documents closest to the query, closest first, each with its metadata."""
        if top_k <= 0 or not self.documents:
            return []
        question = _unit(self._embed([query])[0])
        scores = [sum(a * b for a, b in zip(question, v, strict=True)) for v in self._vectors]
        order = sorted(range(len(scores)), key=lambda i: -scores[i])
        return [(self.documents[i], self.metadatas[i]) for i in order[:top_k]]
