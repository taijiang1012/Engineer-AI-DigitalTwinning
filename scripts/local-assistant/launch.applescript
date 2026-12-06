on run
    set payload to POSIX path of (path to resource "install.py")
    try
        do shell script "export PATH=/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin; python3 " & quoted form of payload & " --from-site"
    on error e
        display dialog e buttons {"OK"} default button 1 with title "Engineer-AI-DigitalTwinning"
    end try
end run
