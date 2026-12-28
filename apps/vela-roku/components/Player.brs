sub startPlayer(detail as object, position as double)
    m.playing = {
        detail: detail, position: position, sequence: 0, elapsed: 0
        message: "Preparing playback…", operation: "start playback"
        index: 0, menu: "", offset: 0, subtitleDelay: 0.0, visible: true, retries: 0
        closing: false, finalSent: false, started: false, failed: false, completed: false, foundEpisode: false
    }
    if detail.title.kind = "episode"
        m.playing.nextTitle = detail.nextUp
        if m.playing.nextTitle <> invalid and m.playing.nextTitle.id = detail.title.id then m.playing.nextTitle = invalid
        if m.playing.nextTitle = invalid and detail.title.seasonId <> invalid then m.playing.lookup = "season"
    end if
    m.browse.visible = false
    m.overlay.visible = true
    m.video.visible = true
    m.video.mute = m.muted
    ' HLS is the only delivery container. An empty originals declaration alone would also allow files.
    client = { device: m.device, protocolVersions: [0], containers: ["hls"], videoCodecs: ["h264"], audioCodecs: ["aac"], subtitleFormats: ["webvtt"], hls: true, mse: false, maxWidth: 1920, maxHeight: 1080 }
    m.playing.startRequest = { titleId: detail.title.id, positionSeconds: position, client: client, allowTranscode: true, idempotencyKey: newKey() }
    drawPlayer()
    request("/playback", m.playing.startRequest, "plan")
end sub

sub retryPlayerStart()
    player = m.playing
    if player = invalid or player.closing or player.startRequest = invalid then return
    if m.task <> invalid
        ' Another request is still in flight: ask again shortly rather than dropping the start.
        m.startRetryTimer.duration = 1
        m.startRetryTimer.control = "start"
        return
    end if
    player.retries = player.retries + 1
    request("/playback", player.startRequest, "plan")
end sub

function schedulePlayerStartRetry(result as object) as boolean
    if result.code < 300 or Type(result.data) <> "roAssociativeArray" then return false
    detail = result.data.error
    seconds = playbackRetryDelay(detail, result.retryAfter, m.playing.retries)
    if seconds = 0 then return false
    player = m.playing
    player.message = "Preparing playback…"
    if (Type(detail.message) = "roString" or Type(detail.message) = "String") and detail.message.Trim() <> "" then player.message = detail.message
    player.visible = true
    drawPlayer()
    m.startRetryTimer.duration = seconds
    m.startRetryTimer.control = "start"
    return true
end function

function playerStartPosition(plan as object, firstLoad as boolean) as dynamic
    position = numberOr(plan.positionSeconds, 0)
    if plan.live = invalid and plan.channelId = invalid then return position
    if plan.live = invalid then return invalid
    if plan.live.mode = "startOver" then return position
    edge = plan.live.liveEdgeSeconds
    if edge <> invalid
        if position >= edge then return invalid
    end if
    recovering = plan.timeshiftRecoveryAtMs <> invalid
    if firstLoad and numberOr(plan.seekGeneration, 1) <= 1 and numberOr(plan.sourceGeneration, 1) <= 1 and not recovering then return invalid
    if edge <> invalid or recovering then return position
    return invalid
end function

sub applyPlan(plan as object)
    player = m.playing
    path = selectedHls(plan)
    player.plan = plan
    url = ""
    if path <> invalid then url = resourceUrl(m.origin, path.url)
    if url = ""
        player.message = "Ether did not offer a playable HLS stream."
        player.failed = true
        player.visible = true
        drawPlayer()
        return
    end if
    player.origin = numberOr(path.timelineOriginSeconds, 0)
    player.position = numberOr(plan.positionSeconds, 0)
    player.seekTarget = playerStartPosition(plan, player.loadedSession <> plan.sessionId)
    player.loadedSession = plan.sessionId
    player.seekReadySince = invalid
    player.seekClock = CreateObject("roTimespan")
    player.started = false
    player.message = "Buffering…"
    content = CreateObject("roSGNode", "ContentNode")
    content.title = player.detail.title.name
    content.url = url
    content.streamFormat = "hls"
    if player.seekTarget <> invalid
        content.PlayStart = player.seekTarget - player.origin
        if content.PlayStart < 0 then content.PlayStart = 0
    end if
    configureCaptions(plan)
    m.video.control = "stop"
    m.video.setCertificatesFile("common:/certs/ca-bundle.crt")
    m.video.content = content
    m.video.control = "play"
    fetchCaptions()
    drawPlayer()
end sub

sub playerResult(callback as string, result as object)
    player = m.playing
    if player = invalid then return
    if callback = "stop"
        leavePlayer()
    else if callback = "observation"
        if not player.closing and not player.completed and player.pendingCommand <> invalid
            command = player.pendingCommand
            player.pendingCommand = invalid
            sendCommand(command)
        end if
    else if callback = "plan" or callback = "command"
        if callback = "plan"
            if not player.closing and schedulePlayerStartRetry(result) then return
            player.startRequest = invalid
        end if
        if success(result) and result.data.sessionId <> invalid
            if player.closing
                player.plan = result.data
            else
                applyPlan(result.data)
            end if
        else if not player.closing
            player.message = "Ether could not " + player.operation + "."
            if callback = "plan" then player.failed = true
            player.visible = true
            drawPlayer()
        end if
    else
        nextResult(callback, result)
    end if
    if callback = "stop" or m.task <> invalid then return
    if player.closing
        continuePlayerClose()
    else if player.completed and player.finalSent <> true
        observation("ended")
    end if
end sub

sub videoStateChanged()
    player = m.playing
    if player = invalid or player.closing or player.plan = invalid then return
    state = m.video.state
    if state <> "playing" and state <> "paused" then player.seekReadySince = invalid
    if state = "playing" or state = "paused"
        player.started = true
        updatePlayerPosition()
        player.message = ""
        if state = "paused" then player.visible = true
        if m.task = invalid and player.seekTarget = invalid then observation(state)
    else if state = "finished"
        player.position = numberOr(player.plan.durationSeconds, player.position)
        if player.nextTitle <> invalid
            player.completed = true
            player.visible = true
            player.index = 0
            if m.task = invalid then observation("ended")
        else
            finishPlayer(true, false)
            return
        end if
    else if state = "error"
        player.message = "Roku could not play this stream."
        player.failed = true
        player.visible = true
    end if
    drawPlayer()
end sub

sub playerTick()
    player = m.playing
    if player = invalid or player.plan = invalid or player.closing then return
    state = m.video.state
    updatePlayerPosition()
    fetchCaptions()
    if m.task = invalid and player.lookup <> invalid
        lookupNext()
    else if m.task = invalid and player.started and not player.completed and not player.failed
        player.elapsed = player.elapsed + 1
        if player.elapsed >= 8
            player.elapsed = 0
            if player.seekTarget <> invalid or (state <> "playing" and state <> "paused") then state = "buffering"
            observation(state)
        end if
    end if
    drawPlayer()
end sub

sub updatePlayerPosition()
    player = m.playing
    if player = invalid or not player.started then return
    state = m.video.state
    if m.video.position = invalid or (state <> "playing" and state <> "paused")
        player.seekReadySince = invalid
        return
    end if
    stamp = player.origin + m.video.position
    if player.seekTarget <> invalid
        target = player.seekTarget
        if target < player.origin then target = player.origin
        if Abs(stamp - target) > 1
            now = player.seekClock.TotalMilliseconds()
            if player.seekReadySince = invalid then player.seekReadySince = now
            if now - player.seekReadySince < 750 then return
            ' Reopen the caption window even when the old cursor still covers the new clock.
            clearPartialCaptions()
        end if
        player.seekTarget = invalid
        player.seekReadySince = invalid
    end if
    player.position = stamp
end sub

sub observation(state as string)
    player = m.playing
    plan = player.plan
    if player.closing or state = "ended" then player.finalSent = true
    player.sequence = player.sequence + 1
    now = CreateObject("roDateTime")
    request(sessionPath() + "/observations", {
        observedAt: now.ToISOString(), sequence: player.sequence, sourceGeneration: plan.sourceGeneration,
        seekGeneration: plan.seekGeneration, positionSeconds: player.position, state: state,
        selectedPathId: plan.selectedPathId, playableRanges: [], audioTrackId: plan.selectedAudioTrackId,
        subtitleTrackId: plan.selectedSubtitleTrackId
    }, "observation")
end sub

function sessionPath() as string
    return "/sessions/" + encode(m.playing.plan.sessionId)
end function

sub sendCommand(command as object)
    player = m.playing
    if player.plan = invalid or player.closing then return
    player.operation = "change playback"
    player.message = "Updating playback…"
    command.sourceGeneration = player.plan.sourceGeneration
    command.seekGeneration = player.plan.seekGeneration
    request(sessionPath() + "/commands", command, "command")
    drawPlayer()
end sub

sub seekTo(position as double)
    player = m.playing
    if not player.started or player.completed then return
    duration = numberOr(player.plan.durationSeconds, 0)
    if position < 0 then position = 0
    if duration > 1 and position >= duration then position = duration - 1
    sendCommand({ kind: "seek", positionSeconds: position })
end sub

sub changeTrack(command as object)
    ' Ether starts the replacement stream at its most recently observed title position.
    m.playing.pendingCommand = command
    state = m.video.state
    if state <> "playing" and state <> "paused" then state = "buffering"
    observation(state)
end sub

sub finishPlayer(completed as boolean, playNext as boolean)
    player = m.playing
    player.closing = true
    if m.startRetryTimer <> invalid then m.startRetryTimer.control = "stop"
    player.completed = completed
    player.playNext = playNext
    if not completed then updatePlayerPosition()
    m.video.control = "stop"
    if m.task = invalid then continuePlayerClose()
end sub

sub continuePlayerClose()
    player = m.playing
    if player.plan = invalid
        leavePlayer()
    else if player.started and player.finalSent <> true
        state = "paused"
        if player.completed then state = "ended"
        observation(state)
    else
        stopSession()
    end if
end sub

sub stopSession()
    plan = m.playing.plan
    if plan = invalid
        leavePlayer()
    else
        request(sessionPath() + "/commands", { kind: "stop", sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration }, "stop")
    end if
end sub

sub hidePlayer()
    if m.startRetryTimer <> invalid then m.startRetryTimer.control = "stop"
    m.playing = invalid
    m.video.control = "stop"
    clearCaptions()
    m.video.visible = false
    m.video.content = invalid
    m.overlay.visible = false
    m.browse.visible = true
end sub

sub leavePlayer()
    player = m.playing
    hidePlayer()
    if player.playNext and player.nextTitle <> invalid
        title = player.nextTitle
        startPlayer({ title: title }, resumePosition(title))
    else if m.page.title = "Vela"
        home(false)
    else
        title = player.detail.title
        request("/titles/" + encode(title.id), invalid, "detail")
    end if
end sub

sub lookupNext()
    player = m.playing
    title = player.detail.title
    kind = player.lookup
    player.lookup = invalid
    if kind = "season"
        if player.seasonCursor = invalid then player.seasonCursor = ""
        request("/titles/" + encode(title.seasonId) + "/children?limit=100&cursor=" + encode(player.seasonCursor), invalid, "nextSeason")
    else if kind = "show"
        request("/titles/" + encode(title.showId), invalid, "nextShow")
    else if kind = "following"
        request("/titles/" + encode(player.followingId) + "/children?limit=1", invalid, "nextFirst")
    end if
end sub

sub nextResult(callback as string, result as object)
    if not success(result) then return
    player = m.playing
    title = player.detail.title
    if callback = "nextSeason"
        for each episode in itemsOrEmpty(result.data.items)
            if player.foundEpisode
                player.nextTitle = episode
                return
            end if
            if episode.id = title.id then player.foundEpisode = true
        end for
        if result.data.nextCursor <> invalid and result.data.nextCursor <> "" and result.data.nextCursor <> player.seasonCursor
            player.seasonCursor = result.data.nextCursor
            player.lookup = "season"
        else if player.foundEpisode and title.showId <> invalid
            player.lookup = "show"
        end if
    else if callback = "nextShow"
        found = false
        for each season in itemsOrEmpty(result.data.seasons)
            if found
                player.followingId = season.id
                player.lookup = "following"
                exit for
            end if
            found = season.id = title.seasonId
        end for
    else if callback = "nextFirst"
        episodes = itemsOrEmpty(result.data.items)
        if episodes.Count() > 0 then player.nextTitle = episodes[0]
    end if
end sub

function playerActions() as object
    player = m.playing
    if player.completed then return [action("Play next episode", "finish-next"), action("Back to title", "exit")]
    if player.failed then return [action("Back to title", "exit")]
    if player.plan = invalid then return []
    if player.menu <> ""
        tracks = player.plan.audioTracks
        selected = player.plan.selectedAudioTrackId
        entries = []
        if player.menu = "subtitles"
            tracks = player.plan.subtitleTracks
            selected = player.plan.selectedSubtitleTrackId
            off = "Off"
            if selected = invalid then off = "Off  ✓"
            entries.Push(action(off, "track", { kind: "tracks", subtitleTrackId: invalid }))
        end if
        for each track in itemsOrEmpty(tracks)
            name = track.name
            if name = invalid or name = "" then name = track.language
            if name = invalid or name = "" then name = "Track " + (entries.Count() + 1).ToStr()
            if track.id = selected then name = name + "  ✓"
            command = { kind: "tracks" }
            if player.menu = "audio"
                command.audioTrackId = track.id
            else
                command.subtitleTrackId = track.id
            end if
            entries.Push(action(name, "track", command))
        end for
        if player.menu = "subtitles" and m.captionTrack <> invalid
            delay = player.subtitleDelay
            if delay > -600 then entries.Push(action("Earlier  0.5 s", "subtitle-delay", delay - 0.5))
            if delay < 600 then entries.Push(action("Later  0.5 s", "subtitle-delay", delay + 0.5))
            entries.Push(action("Reset subtitle delay (" + Str(delay).Trim() + " s)", "subtitle-delay", 0.0))
        end if
        entries.Push(action("Back to controls", "controls"))
        return entries
    end if
    entries = []
    marker = markerAt(player.plan.markers, player.position)
    if marker <> invalid
        if marker.kind = "credits" and marker.final = true and player.nextTitle <> invalid
            entries.Push(action("Skip credits", "finish-next"))
        else
            entries.Push(action("Skip " + marker.kind, "seek", marker.endSeconds))
        end if
    end if
    toggle = "Pause"
    if m.video.state = "paused" then toggle = "Resume"
    entries.Append([action(toggle, "toggle"), action("−10 seconds", "seek", player.position - 10), action("+30 seconds", "seek", player.position + 30)])
    if itemsOrEmpty(player.plan.audioTracks).Count() > 0 then entries.Push(action("Audio", "audio"))
    if itemsOrEmpty(player.plan.subtitleTracks).Count() > 0 then entries.Push(action("Subtitles", "subtitles"))
    if player.nextTitle <> invalid then entries.Push(action("Up Next", "next"))
    return entries
end function

sub drawPlayer()
    player = m.playing
    if player = invalid then return
    emptyGroup(m.overlay)
    entries = playerActions()
    showControls = player.visible or hasSkip(entries)
    if not showControls then return
    rect(m.overlay, "0x090b0ee8", 0, 805, 1920, 275)
    heading = player.detail.title.name
    if player.menu <> "" then heading = "Choose " + player.menu
    if player.completed and player.nextTitle <> invalid then heading = "Up Next  ·  " + player.nextTitle.name
    label(m.overlay, heading, 94, 830, 1460, 40, "0xf5f1e9ff")
    label(m.overlay, timeLabel(player.position), 1624, 838, 230, 29, "0xf5f1e9ff")
    if player.index >= entries.Count() then player.index = 0
    if player.index < player.offset then player.offset = player.index
    if player.index >= player.offset + 4 then player.offset = player.index - 3
    line = { entries: entries, column: player.index, offset: player.offset, cards: false }
    drawShelf(m.overlay, line, 900, true)
    label(m.overlay, player.message, 94, 978, 1725, 26, "0xdcb998ff")
end sub

function playerKey(key as string) as boolean
    player = m.playing
    if key = "back"
        if player.menu <> ""
            player.menu = ""
            player.index = 0
            drawPlayer()
        else if not player.closing
            finishPlayer(player.completed = true, false)
        end if
        return true
    end if
    if player.closing or m.task <> invalid or player.startRequest <> invalid then return true
    entries = playerActions()
    if key = "down" and not player.completed and not player.failed and player.menu = ""
        player.visible = false
    else if key = "up"
        player.visible = true
    else if key = "left" and player.index > 0
        player.index = player.index - 1
    else if key = "right" and player.index + 1 < entries.Count()
        player.index = player.index + 1
    else if key = "play"
        toggleVideo()
    else if key = "rewind"
        seekTo(player.position - 10)
    else if key = "fastforward"
        seekTo(player.position + 30)
    else if key = "OK" and player.index < entries.Count()
        if not player.visible and not hasSkip(entries)
            player.visible = true
        else
            entry = entries[player.index]
            if entry.kind = "seek"
                seekTo(entry.data)
            else if entry.kind = "toggle"
                toggleVideo()
            else if entry.kind = "next" or entry.kind = "finish-next"
                finishPlayer(entry.kind = "finish-next", true)
            else if entry.kind = "exit"
                finishPlayer(player.completed = true, false)
            else if entry.kind = "subtitle-delay"
                player.subtitleDelay = entry.data
                clearPartialCaptions()
                fetchCaptions()
                captionPosition()
            else if entry.kind = "track"
                player.menu = ""
                player.index = 0
                changeTrack(entry.data)
            else
                player.menu = entry.kind
                if entry.kind = "controls" then player.menu = ""
                player.index = 0
            end if
        end if
    end if
    drawPlayer()
    return true
end function

sub toggleVideo()
    if m.video.state = "playing"
        m.video.control = "pause"
    else if m.video.state = "paused"
        m.video.control = "resume"
    end if
end sub

function hasSkip(entries as object) as boolean
    if entries.Count() = 0 then return false
    return entries[0].kind = "seek" or entries[0].kind = "finish-next"
end function
