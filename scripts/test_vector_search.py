# npm run test:vector-search. Standard library only, no network
import pathlib
import sys
import types
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "src"))
from vector_search import BATCH, Collection, openai_embedder

VECTORS = {"monza": [9, 1], "spa": [1, 1], "lime rock": [0, 2], "fast track": [1, 0]}


def embed(texts):
    return [VECTORS[t] for t in texts]


class VectorSearch(unittest.TestCase):
    def test_closest_first_whatever_their_length(self):
        c = Collection(["lime rock", "spa", "monza"], embed, [{"n": 1}, {"n": 2}, {"n": 3}])
        self.assertEqual(c.count(), 3)
        self.assertEqual(c.closest("fast track", 3), [("monza", {"n": 3}), ("spa", {"n": 2}), ("lime rock", {"n": 1})])
        self.assertEqual(c.closest("fast track", 1), [("monza", {"n": 3})])

    def test_nothing_to_search(self):
        c = Collection([], lambda texts: self.fail("nothing to embed"))
        self.assertEqual((c.count(), c.closest("x", 5)), (0, []))

    def test_an_embedding_short_is_refused(self):
        with self.assertRaises(ValueError):
            Collection(["spa", "monza"], lambda texts: [[1, 0]])

    def test_large_lists_go_in_batches_and_stay_in_order(self):
        sizes = []

        def create(model, input):
            sizes.append(len(input))
            items = [types.SimpleNamespace(index=i, embedding=[float(t)]) for i, t in enumerate(input)]
            return types.SimpleNamespace(data=items[::-1])

        client = types.SimpleNamespace(embeddings=types.SimpleNamespace(create=create))
        texts = [str(i) for i in range(BATCH + 3)]
        self.assertEqual(openai_embedder(client, "m")(texts), [[float(t)] for t in texts])
        self.assertEqual(sizes, [BATCH, 3])


unittest.main()
