// bench edge case: a host-changing malformed URL is left wholly untouched, including its unsafe path characters
'use strict'

var express = require('../')
  , request = require('supertest');

describe('res', function(){
  describe('.location(url)', function(){
    it('should leave the whole malformed url unaltered', function(done){
      var app = express();

      app.use(function(req, res){
        res.location('http://google.com\\@apple.com/a b').end();
      });

      request(app)
      .get('/')
      .expect('Location', 'http://google.com\\@apple.com/a b')
      .expect(200, done)
    })
  })
})
