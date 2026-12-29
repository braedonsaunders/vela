sub cancelCaptionRead()
    m.caption.visible = false
    m.caption.text = ""
    if m.captionTask <> invalid
        m.captionTask.unobserveField("response")
        m.captionTask.control = "stop"
        m.captionTask = invalid
    end if
end sub

sub clearCaptions()
    cancelCaptionRead()
    m.captionTrack = invalid
end sub

sub clearPartialCaptions()
    track = m.captionTrack
    if track = invalid or track.complete then return
    cancelCaptionRead()
    track.cues = []
    track.retryAt = 0
end sub

sub configureCaptions(plan as object)
    clearCaptions()
    for each track in itemsOrEmpty(plan.subtitleTracks)
        if track.id = plan.selectedSubtitleTrackId and track.delivery <> invalid and track.delivery.kind = "external"
            format = track.delivery.format
            if format <> "webvtt" and format <> "webvtt-window" then return
            url = resourceUrl(m.origin, track.delivery.url)
            if url <> ""
                m.captionTrack = { url: url, windowed: track.delivery.format = "webvtt-window", cues: [], retryAt: 0, complete: false }
            end if
        end if
    end for
end sub

sub fetchCaptions()
    track = m.captionTrack
    if track = invalid or track.complete or m.captionTask <> invalid then return
    now = CreateObject("roDateTime").AsSeconds()
    if now < track.retryAt then return
    track.retryAt = now + 3
    url = track.url
    if track.windowed
        from = subtitleCueTime(m.playing.position, m.playing.subtitleDelay) - 10
        if from < 0 then from = 0
        url = cueWindow(url, from)
    end if
    m.captionTask = CreateObject("roSGNode", "EtherTask")
    m.captionTask.request = { origin: m.origin, device: m.device, captions: url }
    m.captionTask.observeField("response", "captionsReceived")
    m.captionTask.control = "run"
end sub

sub captionsReceived(event as object)
    if m.captionTask = invalid then return
    if not m.captionTask.IsSameNode(event.GetRoSGNode()) then return
    m.captionTask = invalid
    track = m.captionTrack
    if track = invalid then return
    result = event.GetData()
    if result.code = 200
        track.cues = readCues(result.text)
        track.complete = not track.windowed or result.complete = "1" or result.complete = "true"
        captionPosition()
    else if result.code = 404 and not track.windowed
        track.complete = true
        m.playing.message = "These subtitles are unavailable."
    end if
end sub

sub captionPosition()
    if m.captionTrack = invalid or m.playing = invalid or not m.playing.started then return
    updatePlayerPosition()
    if m.playing.seekTarget <> invalid then return
    body = cueText(m.captionTrack.cues, subtitleCueTime(m.playing.position, m.playing.subtitleDelay))
    y = 905
    if m.playing.visible or hasSkip(playerActions()) then y = 662
    m.caption.translation = [230, y]
    m.caption.text = body
    m.caption.visible = body <> ""
end sub
