using Vela.Windows;

var start = new Uri("http://vela.localhost/vela/");
var cases = new (string? Address, string Destination)[]
{
    ("http://vela.localhost/vela/play/app/id-one?restart=1", "/vela/title/id-one"),
    ("http://vela.localhost/vela/watch/movie-one?from=start", "/vela/title/movie-one"),
    ("http://vela.localhost/vela/title/id-two", "/vela/title/id-two"),
    ("http://vela.localhost/vela/screen/sports/game?event=event%3Afootball", "/vela/screen/sports/game?event=event%3Afootball"),
    ("https://server.example/vela/play/app/id-one", "/vela/"),
    ("http://vela.localhost/vela/play/app/%2Fbad", "/vela/"),
    ("http://vela.localhost/vela/play/app/%5Cbad", "/vela/"),
    ("http://vela.localhost/vela/play/app/%00bad", "/vela/"),
    ("http://vela.localhost/vela/play/app/", "/vela/"),
    (null, "/vela/"),
};
foreach (var (address, destination) in cases)
{
    var expected = new Uri(start, destination);
    var received = WebViewRecovery.Destination(start, address);
    if (received != expected) throw new Exception($"{address}: expected {expected}, received {received}");
}
Console.WriteLine($"{cases.Length} recovery destinations passed.");
