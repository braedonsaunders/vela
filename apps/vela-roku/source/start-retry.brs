' Mirrors core's startRetry. The first request counts toward the server's attempt limit.
function playbackRetryDelay(detail as dynamic, retryAfter as dynamic, retries as integer) as integer
    if Type(detail) <> "roAssociativeArray" then return 0
    if detail.code = "title_unreleased" or Type(detail.retry) <> "roAssociativeArray" then return 0
    retry = detail.retry
    if not (Type(retry.allowed) = "Boolean" or Type(retry.allowed) = "roBoolean") then return 0
    if not retry.allowed then return 0

    preparing = detail.code = "preparing" or detail.code = "preparation_pending"
    attemptLimit = 5
    if preparing then attemptLimit = 120
    attempts = retryNumber(retry.maxAttempts, 3)
    if attempts > attemptLimit then attempts = attemptLimit
    if attempts < retries + 2 then return 0

    seconds = 1
    if not preparing
        exponent = retries
        if exponent > 5 then exponent = 5
        seconds = 2 ^ exponent
        if detail.code = "catchup_unavailable" and seconds < 30 then seconds = 30
    end if
    hint = retryNumber(retry.afterSeconds, 0)
    if hint > seconds then seconds = hint
    if Type(retryAfter) = "String" or Type(retryAfter) = "roString"
        ' Retry-After is a numeric delay. Dates and malformed values supply no delay.
        decimal = CreateObject("roRegex", "^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$", "")
        header = retryAfter.Trim()
        if decimal.IsMatch(header)
            hint = retryNumber(Val(header, 10), 0)
            if hint > seconds then seconds = hint
        end if
    end if
    if seconds > 60
        if preparing then return 60
        return 0
    end if
    return -Int(-seconds)
end function

function retryNumber(value as dynamic, fallback as dynamic) as dynamic
    kind = LCase(Type(value))
    if kind = "integer" or kind = "longinteger" or kind = "float" or kind = "double" or kind = "roint" or kind = "rolonginteger" or kind = "rofloat" or kind = "rodouble"
        if value - value = 0 then return value
    end if
    return fallback
end function
