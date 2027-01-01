using System.Buffers.Binary;

namespace RacingCoach.Collector.RaceDirector.Video;

/// <summary>Slow motion from a film made at normal speed: a copy of an MP4 whose picture is told to last longer. Only the
/// times in its index change, never a picture, so nothing is encoded again and nothing is lost; its sound, which would no
/// longer fit, is left out.</summary>
public static class SlowFilm
{
    private const int MaxIndex = 64 << 20;

    /// <summary>Null when it's done, else why this film couldn't be slowed down; there may be a useless copy then.</summary>
    public static string? Write(string film, string slowed, double speed)
    {
        if (speed is not (> 0 and < 1))
            return "not a slow speed";
        File.Copy(film, slowed, overwrite: true);
        using var file = new FileStream(slowed, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
        var head = new byte[16];
        var seen = new List<string>();
        uint? picture = null; // the picture's track
        for (long at = 0; at + 8 <= file.Length;)
        {
            file.Position = at;
            var got = file.ReadAtLeast(head, 16, throwOnEndOfStream: false);
            var (size, body) = Size(head, got, file.Length - at);
            var kind = System.Text.Encoding.Latin1.GetString(head, 4, 4);
            if (seen.Count < 8)
                seen.Add(kind);
            if (size < body || at + size > file.Length)
                return $"unreadable at {at} of {file.Length} bytes ({string.Join(" ", seen)})";
            // The index, and for a film written in pieces, each piece's own
            if (kind is "moov" or "moof" or "sidx" or "mfra")
            {
                if (size > MaxIndex)
                    return $"a {kind} of {size} bytes";
                var index = new byte[size - body];
                file.Position = at + body;
                file.ReadExactly(index);
                if (kind == "moov")
                {
                    if (Slow(index, speed, out var track) is { } problem)
                        return $"{problem} ({string.Join(" ", seen)})";
                    picture = track;
                }
                else if (picture is not { } video)
                    return $"{kind} before moov";
                else if (kind != "sidx")
                    Silence(index, kind == "moof" ? "traf" : "tfra", video);
                else if (BinaryPrimitives.ReadUInt32BigEndian(index.AsSpan(4)) == video)
                    BinaryPrimitives.WriteUInt32BigEndian(index.AsSpan(8), (uint)Math.Round(BinaryPrimitives.ReadUInt32BigEndian(index.AsSpan(8)) * speed));
                file.Position = at + body;
                file.Write(index);
            }
            at += size;
        }
        return picture is null ? $"no index ({string.Join(" ", seen)})" : null;
    }

    /// <summary>Takes every track but the picture's out of a piece's index.</summary>
    private static void Silence(Span<byte> index, string kind, uint picture)
    {
        foreach (var (start, size, body) in Boxes(index))
        {
            if (!Is(index, start + 4, kind))
                continue;
            var box = index.Slice(start + body, size - body);
            if (kind == "traf")
            {
                if (Find(box, "tfhd") is not { } about)
                    continue;
                box = box[about];
            }
            if (BinaryPrimitives.ReadUInt32BigEndian(box[4..]) != picture)
                "free"u8.CopyTo(index[(start + 4)..]);
        }
    }

    private static string? Slow(Span<byte> moov, double speed, out uint picture)
    {
        picture = 0;
        ulong length = 0;
        if (Find(moov, "mvhd") is not { } movie)
            return "no mvhd";
        foreach (var (start, size, body) in Boxes(moov))
        {
            if (!Is(moov, start + 4, "trak"))
                continue;
            var track = moov.Slice(start + body, size - body);
            if (Find(track, "mdia") is not { } m || Find(track[m], "hdlr") is not { } h || Find(track[m], "mdhd") is not { } d || Find(track, "tkhd") is not { } t)
                return "a track without its headings";
            var media = track[m];
            if (!Is(media[h], 8, "vide"))
            {
                "free"u8.CopyTo(moov[(start + 4)..]); // skipped by whatever reads it
                continue;
            }
            if (picture != 0)
                return "two pictures";
            picture = BinaryPrimitives.ReadUInt32BigEndian(track[t][(track[t][0] == 1 ? 20 : 12)..]);
            // Fewer ticks to the second: each picture's own ticks stay as they are
            var ticks = media[d][(media[d][0] == 1 ? 20 : 12)..];
            var scale = BinaryPrimitives.ReadUInt32BigEndian(ticks) * speed;
            if (scale < 1 || Math.Abs(Math.Round(scale) / scale - 1) > 0.005)
                return FormattableString.Invariant($"{scale / speed} ticks a second can't be slowed to {speed}x");
            BinaryPrimitives.WriteUInt32BigEndian(ticks, (uint)Math.Round(scale));
            // These are on the movie's own clock
            length = Math.Max(length, Longer(track[t], track[t][0] == 1 ? 28 : 20, track[t][0] == 1, speed));
            if (Find(track, "edts") is { } edits && Find(track[edits], "elst") is { } e)
            {
                var list = track[edits][e];
                var wide = list[0] == 1;
                var count = BinaryPrimitives.ReadUInt32BigEndian(list[4..]);
                for (var i = 0; i < count; i++)
                    Longer(list, 8 + i * (wide ? 20 : 12), wide, speed);
            }
        }
        if (picture == 0)
            return "no picture";
        // Windows leaves each track's length 0 in a film written in pieces, and won't read one that gives no length at all
        var head = moov[movie];
        if (length == 0)
            length = (ulong)Math.Round((head[0] == 1 ? BinaryPrimitives.ReadUInt64BigEndian(head[24..]) : BinaryPrimitives.ReadUInt32BigEndian(head[16..])) / speed);
        if (Find(moov, "mvex") is { } pieces)
        {
            var more = moov[pieces];
            if (Find(more, "mehd") is { } whole)
                Longer(more[whole], 4, more[whole][0] == 1, speed);
            Silence(more, "trex", picture);
        }
        else if (length == 0)
            return "no length";
        if (head[0] == 1)
            BinaryPrimitives.WriteUInt64BigEndian(head[24..], length);
        else
            BinaryPrimitives.WriteUInt32BigEndian(head[16..], (uint)Math.Min(length, uint.MaxValue));
        return null;
    }

    private static ulong Longer(Span<byte> box, int at, bool wide, double speed)
    {
        var value = wide ? BinaryPrimitives.ReadUInt64BigEndian(box[at..]) : BinaryPrimitives.ReadUInt32BigEndian(box[at..]);
        var longer = (ulong)Math.Round(value / speed);
        if (wide)
            BinaryPrimitives.WriteUInt64BigEndian(box[at..], longer);
        else
            BinaryPrimitives.WriteUInt32BigEndian(box[at..], (uint)Math.Min(longer, uint.MaxValue));
        return longer;
    }

    private static bool Is(ReadOnlySpan<byte> bytes, int at, string kind) =>
        bytes.Length >= at + 4 && bytes[at] == kind[0] && bytes[at + 1] == kind[1] && bytes[at + 2] == kind[2] && bytes[at + 3] == kind[3];

    /// <summary>A box's size and how much of it is its heading.</summary>
    private static (long Size, int Body) Size(ReadOnlySpan<byte> head, int got, long left)
    {
        var size = got < 8 ? 0 : BinaryPrimitives.ReadUInt32BigEndian(head);
        return size switch
        {
            0 => (left, 8),
            1 => got < 16 ? (0, 16) : (BinaryPrimitives.ReadInt64BigEndian(head[8..]), 16),
            _ => (size, 8),
        };
    }

    private static List<(int Start, int Size, int Body)> Boxes(ReadOnlySpan<byte> inside)
    {
        var found = new List<(int, int, int)>();
        for (var at = 0; at + 8 <= inside.Length;)
        {
            var (size, body) = Size(inside[at..], inside.Length - at, inside.Length - at);
            if (size < body || size > inside.Length - at)
                break;
            found.Add((at, (int)size, body));
            at += (int)size;
        }
        return found;
    }

    private static Range? Find(ReadOnlySpan<byte> inside, string kind)
    {
        foreach (var (start, size, body) in Boxes(inside))
            if (Is(inside, start + 4, kind))
                return (start + body)..(start + size);
        return null;
    }
}
