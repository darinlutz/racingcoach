using System.Buffers.Binary;

namespace RacingCoach.Collector.RaceDirector.Video;

/// <summary>Slow motion from a film made at normal speed: a copy of an MP4 whose picture is told to last longer. Only the
/// times in its index change, never a picture, so nothing is encoded again and nothing is lost; its sound, which would no
/// longer fit, is left out.</summary>
public static class SlowFilm
{
    private const int MaxIndex = 64 << 20;

    /// <summary>False when it isn't an MP4 this understands; there may be a useless copy then.</summary>
    public static bool Write(string film, string slowed, double speed)
    {
        if (speed is not (> 0 and < 1))
            return false;
        File.Copy(film, slowed, overwrite: true);
        using var file = new FileStream(slowed, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
        var head = new byte[16];
        for (long at = 0; at + 8 <= file.Length;)
        {
            file.Position = at;
            var got = file.ReadAtLeast(head, 16, throwOnEndOfStream: false);
            var (size, body) = Size(head, got, file.Length - at);
            if (size < body || at + size > file.Length)
                return false;
            if (Is(head, 4, "moov"))
            {
                if (size > MaxIndex)
                    return false;
                var index = new byte[size - body];
                file.Position = at + body;
                file.ReadExactly(index);
                if (!Slow(index, speed))
                    return false;
                file.Position = at + body;
                file.Write(index);
                return true;
            }
            at += size;
        }
        return false;
    }

    private static bool Slow(Span<byte> moov, double speed)
    {
        ulong length = 0;
        // Written in fragments: the times are elsewhere
        if (Find(moov, "mvex") is not null || Find(moov, "mvhd") is not { } movie)
            return false;
        foreach (var (start, size, body) in Boxes(moov))
        {
            if (!Is(moov, start + 4, "trak"))
                continue;
            var track = moov.Slice(start + body, size - body);
            if (Find(track, "mdia") is not { } m || Find(track[m], "hdlr") is not { } h || Find(track[m], "mdhd") is not { } d || Find(track, "tkhd") is not { } t)
                return false;
            var media = track[m];
            if (!Is(media[h], 8, "vide"))
            {
                "free"u8.CopyTo(moov[(start + 4)..]); // skipped by whatever reads it
                continue;
            }
            // Fewer ticks to the second: each picture's own ticks stay as they are
            var ticks = media[d][(media[d][0] == 1 ? 20 : 12)..];
            var scale = BinaryPrimitives.ReadUInt32BigEndian(ticks);
            if (scale * speed < 100)
                return false;
            BinaryPrimitives.WriteUInt32BigEndian(ticks, (uint)Math.Round(scale * speed));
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
        if (length == 0)
            return false;
        var head = moov[movie];
        if (head[0] == 1)
            BinaryPrimitives.WriteUInt64BigEndian(head[24..], length);
        else
            BinaryPrimitives.WriteUInt32BigEndian(head[16..], (uint)Math.Min(length, uint.MaxValue));
        return true;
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
