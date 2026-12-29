#pragma once

#include <cmath>
#include <cstdlib>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

namespace vela::guide::detail {

// The engine has no host JSON dependency. Parsing happens only on prop updates.
struct Json {
    enum class Kind { Null, Boolean, Number, String, Array, Object };
    Kind kind = Kind::Null;
    bool boolean = false;
    double number = 0;
    std::string string;
    std::vector<Json> array;
    std::unordered_map<std::string, Json> object;

    const Json& get(const char* name) const {
        static const Json missing;
        const auto found = object.find(name);
        return found == object.end() ? missing : found->second;
    }
    bool flag(bool fallback = false) const { return kind == Kind::Boolean ? boolean : fallback; }
    double numeric(double fallback = 0) const { return kind == Kind::Number ? number : fallback; }
};

class JsonReader {
public:
    explicit JsonReader(std::string_view input) : input(input) {}

    Json parse() {
        Json result = value(0);
        whitespace();
        if (!input.empty()) invalid();
        return result;
    }

    /** Consume a top-level array without retaining more than one parsed item. */
    template <class Visit>
    bool visitArray(Visit&& visit) {
        whitespace();
        if (!take('[')) return false;
        whitespace();
        if (!take(']')) {
            do {
                visit(value(1));
                whitespace();
            } while (take(','));
            if (!take(']')) invalid();
        }
        whitespace();
        if (!input.empty()) invalid();
        return true;
    }

private:
    std::string_view input;

    [[noreturn]] static void invalid() { throw std::invalid_argument("Invalid guide JSON"); }

    void whitespace() {
        while (!input.empty() && std::string_view(" \t\r\n").find(input.front()) != std::string_view::npos) {
            input.remove_prefix(1);
        }
    }

    bool take(char character) {
        if (input.empty() || input.front() != character) return false;
        input.remove_prefix(1);
        return true;
    }

    bool take(std::string_view token) {
        if (input.substr(0, token.size()) != token) return false;
        input.remove_prefix(token.size());
        return true;
    }

    char next() {
        if (input.empty()) invalid();
        const char character = input.front();
        input.remove_prefix(1);
        return character;
    }

    unsigned hex4() {
        unsigned result = 0;
        for (int i = 0; i < 4; ++i) {
            const char digit = next();
            result *= 16;
            if (digit >= '0' && digit <= '9') result += digit - '0';
            else if (digit >= 'a' && digit <= 'f') result += digit - 'a' + 10;
            else if (digit >= 'A' && digit <= 'F') result += digit - 'A' + 10;
            else invalid();
        }
        return result;
    }

    static void utf8(std::string& result, unsigned cp) {
        if (cp <= 0x7f) {
            result.push_back(static_cast<char>(cp));
            return;
        }
        if (cp <= 0x7ff) {
            result.push_back(static_cast<char>(0xc0 | (cp >> 6)));
        } else {
            if (cp <= 0xffff) result.push_back(static_cast<char>(0xe0 | (cp >> 12)));
            else {
                result.push_back(static_cast<char>(0xf0 | (cp >> 18)));
                result.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3f)));
            }
            result.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3f)));
        }
        result.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
    }

    std::string quoted() {
        if (!take('"')) invalid();
        std::string result;
        for (;;) {
            const char character = next();
            if (character == '"') return result;
            if (static_cast<unsigned char>(character) < 32) invalid();
            if (character != '\\') {
                result.push_back(character);
                continue;
            }
            switch (next()) {
            case '"': result.push_back('"'); break;
            case '\\': result.push_back('\\'); break;
            case '/': result.push_back('/'); break;
            case 'b': result.push_back('\b'); break;
            case 'f': result.push_back('\f'); break;
            case 'n': result.push_back('\n'); break;
            case 'r': result.push_back('\r'); break;
            case 't': result.push_back('\t'); break;
            case 'u': {
                unsigned cp = hex4();
                if (cp >= 0xd800 && cp <= 0xdbff) {
                    if (!take("\\u")) invalid();
                    const unsigned low = hex4();
                    if (low < 0xdc00 || low > 0xdfff) invalid();
                    cp = 0x10000 + ((cp - 0xd800) << 10) + low - 0xdc00;
                } else if (cp >= 0xdc00 && cp <= 0xdfff) {
                    invalid();
                }
                utf8(result, cp);
                break;
            }
            default: invalid();
            }
        }
    }

    bool digits() {
        const size_t before = input.size();
        while (!input.empty() && input.front() >= '0' && input.front() <= '9') input.remove_prefix(1);
        return input.size() != before;
    }

    double number() {
        const auto original = input;
        take('-');
        if (!take('0') && !digits()) invalid();
        if (take('.') && !digits()) invalid();
        if (take('e') || take('E')) {
            if (!take('+')) take('-');
            if (!digits()) invalid();
        }
        const std::string token(original.substr(0, original.size() - input.size()));
        char* end = nullptr;
        const double result = std::strtod(token.c_str(), &end);
        if (end != token.data() + token.size() || !std::isfinite(result)) invalid();
        return result;
    }

    Json value(unsigned depth) {
        if (depth > 64) invalid();
        whitespace();
        Json result;
        if (take('{')) {
            result.kind = Json::Kind::Object;
            whitespace();
            if (take('}')) return result;
            do {
                whitespace();
                auto name = quoted();
                whitespace();
                if (!take(':')) invalid();
                result.object.insert_or_assign(std::move(name), value(depth + 1));
                whitespace();
            } while (take(','));
            if (!take('}')) invalid();
        } else if (take('[')) {
            result.kind = Json::Kind::Array;
            whitespace();
            if (take(']')) return result;
            do {
                result.array.push_back(value(depth + 1));
                whitespace();
            } while (take(','));
            if (!take(']')) invalid();
        } else if (!input.empty() && input.front() == '"') {
            result.kind = Json::Kind::String;
            result.string = quoted();
        } else if (take("true")) {
            result.kind = Json::Kind::Boolean;
            result.boolean = true;
        } else if (take("false")) {
            result.kind = Json::Kind::Boolean;
        } else if (!take("null")) {
            result.kind = Json::Kind::Number;
            result.number = number();
        }
        return result;
    }
};

} // namespace vela::guide::detail
