using System.Text.Json;
using Vela.Windows;

static void Check(bool result, string description)
{
    if (!result) throw new Exception(description);
}

double film = 24000d / 1001d;
Check(DisplayMatch.SelectRefresh(film, 23, film, [23, 59, 119]) == (0, true), "Exact refresh is already matched");
Check(DisplayMatch.SelectRefresh(120, 120, 24, [60, 120]) == (0, true), "Retain a compatible multiple when the exact rate is unavailable");
Check(DisplayMatch.SelectRefresh(120, 120, 24, [24, 60, 120]) == (24, false), "Prefer the film rate when supported");
Check(DisplayMatch.SelectRefresh(60, 60, film, [60, 119]) == (119, false), "Choose a supported exact multiple");
Check(DisplayMatch.SelectRefresh(24, 23, film, [23]) == (0, false), "Never submit the current DEVMODE even when its reported rational rate disagrees");
Check(DisplayMatch.SelectRefresh(60, 60, film, [60]) == (0, false), "Leave a fixed refresh display alone");

var path = Directory.CreateTempSubdirectory("vela-display-matching-").FullName;
try
{
    var file = Path.Combine(path, "playback.json");
    var defaults = PlaybackSettings.Load(path);
    Check(!defaults.MatchFrameRate && !defaults.MatchDynamicRange && !File.Exists(file), "Fresh installs default off without writing a file");
    File.WriteAllText(file, """{"MATCHDYNAMICRANGE":true,"exclusive":true,"passthrough":["ac3"],"futureOption":{"value":5}}""");
    var original = PlaybackSettings.Load(path);
    Check(!original.MatchFrameRate && original.MatchDynamicRange, "Explicit values win and absent values follow the new default");
    PlaybackSettings.SetDisplayMatching(path, "matchFrameRate", true);
    var saved = PlaybackSettings.SetDisplayMatching(path, "matchDynamicRange", false);
    var reopened = PlaybackSettings.Load(path);
    Check(saved.MatchFrameRate && !saved.MatchDynamicRange && reopened.MatchFrameRate && !reopened.MatchDynamicRange, "Both choices survive a reload");
    Check(reopened.Exclusive && reopened.WantedPassthrough().SequenceEqual(["ac3"]), "Other audio settings survive");
    using var document = JsonDocument.Parse(File.ReadAllText(file));
    Check(document.RootElement.GetProperty("futureOption").GetProperty("value").GetInt32() == 5, "Unknown keys survive");
    Check(!document.RootElement.TryGetProperty("MATCHDYNAMICRANGE", out _), "Replacing a key is case-insensitive");
    File.WriteAllText(file, "{");
    try
    {
        PlaybackSettings.SetDisplayMatching(path, "matchFrameRate", true);
        throw new InvalidOperationException("A malformed settings file should be preserved");
    }
    catch (JsonException) { }
    Check(File.ReadAllText(file) == "{", "A failed write leaves the previous file in place");
}
finally { Directory.Delete(path, recursive: true); }

Console.WriteLine("Display matching preferences and refresh selection passed.");
