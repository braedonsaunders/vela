using System.Text.Json;
using Vela.Windows;

internal static class PlaybackRecoveryChecks
{
    private static void Expect(bool value, string message)
    {
        if (!value) throw new InvalidOperationException(message);
    }

    internal static void Run()
    {
        ReplacesHungWorker();
        ReplacesFaultedWorker();
        ReplacesSaturatedWorker();
    }

    private static void ReplacesHungWorker()
    {
        using var first = JsonDocument.Parse("""{"plan":{"sessionId":"first","selectedPathId":"original"},"attachmentKey":"file"}""");
        using var pending = JsonDocument.Parse("""{"plan":{"sessionId":"first","sourceGeneration":2}}""");
        using var restarted = JsonDocument.Parse("""{"plan":{"sessionId":"second","selectedPathId":"original","positionSeconds":830},"attachmentKey":"file"}""");
        using var reattached = JsonDocument.Parse("""{"plan":{"sessionId":"second","selectedPathId":"original","positionSeconds":830},"attachmentKey":"new-file"}""");
        var original = first.RootElement;
        var newer = restarted.RootElement;
        var otherAttachment = reattached.RootElement;
        var originalAttachment = PlaybackRecovery.Attachment.Read(original);
        var newerAttachment = PlaybackRecovery.Attachment.Read(newer);
        var recovery = new PlaybackRecovery();
        long clock = 0;

        PlaybackRecovery.Recovery Hang(PlaybackRecovery.Attachment? attempted, JsonElement latest)
        {
            using var entered = new ManualResetEventSlim();
            using var release = new ManualResetEventSlim();
            using var closed = new ManualResetEventSlim();
            using var lane = new PlaybackLane(closed.Set, () => Interlocked.Read(ref clock));
            lane.Post(() => { entered.Set(); release.Wait(); });
            try
            {
                Expect(entered.Wait(TimeSpan.FromSeconds(5)), "The fresh lane starts work");
                Interlocked.Add(ref clock, (long)PlaybackRecovery.LaneTimeout.TotalMilliseconds - 1);
                Expect(recovery.Check(lane.Unresponsive(PlaybackRecovery.LaneTimeout), attempted, null, latest)
                    == PlaybackRecovery.Recovery.None, "A native call gets its full deadline");
                Interlocked.Increment(ref clock);
                var result = recovery.Check(lane.Unresponsive(PlaybackRecovery.LaneTimeout), attempted, null, latest);
                lane.Dispose();
                Expect(!closed.IsSet, "Retirement does not wait for the old native call");
                if (result == PlaybackRecovery.Recovery.ReplaceLane)
                {
                    using var ticked = new ManualResetEventSlim();
                    using var replacementClosed = new ManualResetEventSlim();
                    using (var replacement = new PlaybackLane(replacementClosed.Set, () => Interlocked.Read(ref clock)))
                    {
                        replacement.Tick(ticked.Set);
                        Expect(ticked.Wait(TimeSpan.FromSeconds(5)) && !closed.IsSet,
                            "The replacement does work while the old lane is still blocked");
                    }
                    Expect(replacementClosed.Wait(TimeSpan.FromSeconds(5)), "The replacement test lane closes");
                }
                return result;
            }
            finally
            {
                release.Set();
                Expect(closed.Wait(TimeSpan.FromSeconds(5)), "The retired lane closes if the old call returns");
            }
        }

        Expect(recovery.Apply(original, mount: true) == PlaybackRecovery.PropsAction.Open, "Mount the initial player");
        Expect(recovery.Apply(newer) == PlaybackRecovery.PropsAction.Update, "A normal title change uses the existing lane");
        Expect(Hang(originalAttachment, original) == PlaybackRecovery.Recovery.ReplaceLane, "Replace the first hung lane");
        Expect(recovery.Apply(original) == PlaybackRecovery.PropsAction.Ignore &&
            recovery.Apply(default) == PlaybackRecovery.PropsAction.Ignore &&
            recovery.Apply(pending.RootElement) == PlaybackRecovery.PropsAction.Ignore &&
            recovery.Apply(original, mount: true) == PlaybackRecovery.PropsAction.Ignore, "Wait through stale props, a plan gap and a stale remount");
        Expect(recovery.Apply(newer) == PlaybackRecovery.PropsAction.Open, "Open the page's recovery plan on the fresh lane");
        Expect(recovery.Apply(newer) == PlaybackRecovery.PropsAction.Update, "Only open the replacement once");

        var watchdog = new FirstFrameWatchdog(() => clock);
        var opening = new PlaybackRecovery.Opening(newerAttachment!, 0, "original", watchdog);
        watchdog.MediaWritten(FirstFrameWatchdog.ReadyBytes);
        clock += FirstFrameWatchdog.TimeoutMs;
        Expect(recovery.Check(false, newerAttachment, opening, otherAttachment) == PlaybackRecovery.Recovery.None,
            "A superseded opening cannot change decoders");
        Expect(recovery.Check(false, newerAttachment, opening, newer) == PlaybackRecovery.Recovery.UseSoftwareDecoder,
            "First-frame decoder fallback still works after a lane replacement");
        Expect(recovery.Check(false, newerAttachment, opening, newer) == PlaybackRecovery.Recovery.None,
            "Decoder fallback happens only once");
        Expect(Hang(newerAttachment, otherAttachment) == PlaybackRecovery.Recovery.ReplaceLane &&
            recovery.Apply(otherAttachment) == PlaybackRecovery.PropsAction.Open,
            "The second replacement can immediately open an already queued attachment of the same session");
        Expect(recovery.DecoderFallback == FirstFrameWatchdog.Reason, "A replacement keeps the chosen software decoder");
        Expect(Hang(PlaybackRecovery.Attachment.Read(otherAttachment), otherAttachment) == PlaybackRecovery.Recovery.Unavailable &&
            recovery.Unavailable && recovery.Apply(newer, mount: true) == PlaybackRecovery.PropsAction.Ignore,
            "The third lane failure makes playback unavailable, including later mounts");

        var queuedRestart = new PlaybackRecovery();
        Expect(queuedRestart.Check(true, originalAttachment, null, newer) == PlaybackRecovery.Recovery.ReplaceLane &&
            queuedRestart.Apply(newer) == PlaybackRecovery.PropsAction.Open, "Open a new session already queued behind a hung call");

        var decoderFirst = new PlaybackRecovery();
        var initialWatchdog = new FirstFrameWatchdog(() => clock);
        initialWatchdog.MediaWritten(FirstFrameWatchdog.ReadyBytes);
        clock += FirstFrameWatchdog.TimeoutMs;
        Expect(decoderFirst.Check(false, originalAttachment, new(originalAttachment!, 0, "original", initialWatchdog), original)
            == PlaybackRecovery.Recovery.UseSoftwareDecoder, "First-frame fallback remains available on the initial lane");
    }

    private static void ReplacesFaultedWorker()
    {
        using var closed = new ManualResetEventSlim();
        using var lane = new PlaybackLane(closed.Set, () => 0);
        lane.Post(() => throw new InvalidOperationException("Test worker failure"));
        Expect(closed.Wait(TimeSpan.FromSeconds(5)), "The faulted lane closes");
        Expect(new PlaybackRecovery().Check(lane.Unresponsive(PlaybackRecovery.LaneTimeout), null, null, default)
            == PlaybackRecovery.Recovery.ReplaceLane, "A faulted lane is replaced before the timeout");
    }

    private static void ReplacesSaturatedWorker()
    {
        using (var entered = new ManualResetEventSlim())
        using (var resumeSaturatedLane = new ManualResetEventSlim())
        using (var closed = new ManualResetEventSlim())
        using (var lane = new PlaybackLane(closed.Set, () => 0))
        {
            lane.Post(() => { entered.Set(); resumeSaturatedLane.Wait(); });
            try
            {
                Expect(entered.Wait(TimeSpan.FromSeconds(5)), "The lane is busy");
                for (int i = 0; i < 129; i++) lane.Post(() => {});
                Expect(new PlaybackRecovery().Check(lane.Unresponsive(PlaybackRecovery.LaneTimeout), null, null, default)
                    == PlaybackRecovery.Recovery.ReplaceLane, "A saturated queue is replaced before the timeout");
            }
            finally
            {
                lane.Dispose();
                resumeSaturatedLane.Set();
                Expect(closed.Wait(TimeSpan.FromSeconds(5)), "The saturated lane closes after retirement");
            }
        }
    }
}
