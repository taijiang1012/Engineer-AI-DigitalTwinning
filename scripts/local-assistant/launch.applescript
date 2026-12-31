on run
    set installer to POSIX path of (path to resource "install-mac.sh")
    try
        do shell script "/bin/sh " & quoted form of installer & " --bundled --from-site"
    on error e
        display dialog e buttons {"OK"} default button 1 with title "Engineer-AI-DigitalTwinning"
    end try
end run
