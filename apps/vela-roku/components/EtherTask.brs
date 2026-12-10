sub init()
    m.top.functionName = "execute"
end sub

sub execute()
    request = m.top.request
    if request.captions <> invalid
        m.top.response = transfer(request.origin, request.device, request.captions, invalid, invalid, true)
        return
    end if
    result = transfer(request.origin, request.device, request.path, request.body, request.token)
    if result.code = 401 and request.refresh <> invalid
        refresh = { device: request.device, refreshToken: request.refresh, idempotencyKey: request.refreshKey }
        rotation = transfer(request.origin, request.device, "/auth/refresh", refresh, invalid)
        if rotation.code = 200 and rotation.data <> invalid and rotation.data.accessToken <> invalid
            result = transfer(request.origin, request.device, request.path, request.body, rotation.data.accessToken)
            result.tokens = rotation.data
            result.refreshKey = newKey()
        else
            result = rotation
            result.retryRefresh = rotation.code = 409
        end if
    end if
    m.top.response = result
end sub

function transfer(origin as string, device as object, path as string, body as dynamic, token as dynamic, raw = false as boolean) as object
    url = CreateObject("roUrlTransfer")
    port = CreateObject("roMessagePort")
    url.SetMessagePort(port)
    address = origin + "/vela/v0" + path
    if raw then address = resourceUrl(origin, path)
    if address = "" then return { code: 0 }
    url.SetUrl(address)
    url.SetCertificatesFile("common:/certs/ca-bundle.crt")
    url.EnableEncodings(true)
    url.RetainBodyOnError(true)
    url.AddHeader("Accept", "application/json")
    url.AddHeader("X-Vela-Device-Id", device.id)
    if token <> invalid then url.AddHeader("Authorization", "Bearer " + token)
    if body = invalid
        started = url.AsyncGetToString()
    else
        url.AddHeader("Content-Type", "application/json")
        started = url.AsyncPostFromString(FormatJson(body))
    end if
    if not started then return { code: 0 }
    event = Wait(25000, port)
    if Type(event) <> "roUrlEvent"
        url.AsyncCancel()
        return { code: 0 }
    end if
    headers = event.GetResponseHeaders()
    if raw
        result = { code: event.GetResponseCode(), text: event.GetString() }
        if headers <> invalid then result.complete = headers["X-Ether-Subtitle-Complete"]
        return result
    end if
    result = { code: event.GetResponseCode(), data: ParseJson(event.GetString()) }
    if headers <> invalid
        for each name in headers
            if LCase(name) = "retry-after" then result.retryAfter = headers[name]
        end for
    end if
    return result
end function
