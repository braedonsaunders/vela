' Ether's WebVTT timestamps are on the title timeline, including windowed documents.
function readCues(document as string) as object
    cues = []
    if Len(document) > 8388608 then return cues
    lines = CreateObject("roRegex", "\r?\n", "")
    blocks = CreateObject("roRegex", "(\r?\n){2,}", "")
    timing = CreateObject("roRegex", "^((?:[0-9]+:)?[0-9]{2}:[0-9]{2}\.[0-9]{3})[ \t]+-->[ \t]+((?:[0-9]+:)?[0-9]{2}:[0-9]{2}\.[0-9]{3})(?:[ \t]|$)", "")
    tags = CreateObject("roRegex", "<[^>]*>", "")
    for each block in blocks.Split(document)
        if Left(block, 4) <> "NOTE" and Left(block, 5) <> "STYLE" and Left(block, 6) <> "REGION"
            rows = lines.Split(block)
            bounds = timing.Match(rows[0])
            firstText = 1
            if bounds.Count() = 0 and rows.Count() > 1
                bounds = timing.Match(rows[1])
                firstText = 2
            end if
            if bounds.Count() = 3 and firstText < rows.Count()
                start = cueTime(bounds[1])
                finish = cueTime(bounds[2])
                body = ""
                for index = firstText to rows.Count() - 1
                    if body <> "" then body = body + Chr(10)
                    body = body + tags.ReplaceAll(rows[index], "")
                end for
                body = body.Replace("&lt;", "<").Replace("&gt;", ">").Replace("&nbsp;", " ").Replace("&amp;", "&")
                if finish > start and body <> "" then cues.Push({ start: start, finish: finish, text: body })
            end if
        end if
        if cues.Count() >= 10000 then exit for
    end for
    return cues
end function

function cueTime(timestamp as string) as dynamic
    seconds = 0
    separator = CreateObject("roRegex", ":", "")
    for each part in separator.Split(timestamp)
        seconds = seconds * 60 + Val(part)
    end for
    return seconds
end function

function cueText(cues as object, position as double) as string
    body = ""
    for each cue in cues
        if position >= cue.start and position < cue.finish
            if body <> "" then body = body + Chr(10)
            body = body + cue.text
        end if
    end for
    return body
end function

function cueWindow(url as string, position as double) as string
    offset = CreateObject("roRegex", "from_ms=[0-9]+", "")
    stamp = Int(position * 1000).ToStr()
    if offset.IsMatch(url) then return offset.Replace(url, "from_ms=" + stamp)
    separator = "?"
    if Instr(1, url, "?") > 0 then separator = "&"
    return url + separator + "from_ms=" + stamp
end function

function subtitleCueTime(position as double, delay as double) as double
    return position - delay
end function
