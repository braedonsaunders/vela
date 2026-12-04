namespace Vela.Windows;

internal static class WebViewRecovery
{
    internal static Uri Destination(Uri appStart, string? address)
    {
        if (!Uri.TryCreate(address, UriKind.Absolute, out var current) ||
            current.GetLeftPart(UriPartial.Authority) != appStart.GetLeftPart(UriPartial.Authority) ||
            current.UserInfo.Length != 0) return appStart;

        // Leave immersive playback so a broken session is never relaunched during recovery.
        foreach (var prefix in new[] { "/vela/play/app/", "/vela/watch/", "/vela/title/" })
        {
            if (!current.AbsolutePath.StartsWith(prefix, StringComparison.Ordinal)) continue;
            var segment = current.AbsolutePath[prefix.Length..];
            if (segment.Length == 0 || segment.Contains('/')) return appStart;
            var id = Uri.UnescapeDataString(segment);
            if (id is "." or ".." || id.Any(c => c is '/' or '\\' || char.IsControl(c))) return appStart;
            return new Uri(appStart, "title/" + Uri.EscapeDataString(id));
        }
        return current.AbsolutePath.StartsWith("/vela/", StringComparison.Ordinal) ? current : appStart;
    }
}
